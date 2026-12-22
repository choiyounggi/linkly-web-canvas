import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { discover, type DiscoveredComponent, type DiscoverProblem } from '@linkly/importer';
import { TAILWIND_VERSION } from '@linkly/pack-shadcn';
import { hasTailwindMajor, tailwindMajorWarning } from '@linkly/registry';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ProjectRepository } from '../projects/repository';
import {
  DEFAULT_SOURCE_LIMITS,
  extractZip,
  ZipRejected,
  type SourceLimits,
  type ZipProblem,
} from './extract';
import { isProjectId, type ProjectFiles } from './project-files';

/** Folder name under `src/vendor`: also the palette category of its components. */
export const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Project folder that holds one folder per uploaded source. */
export const VENDOR_DIR = 'src/vendor';

export interface SourceResult {
  name: string;
  /** Files in the source folder. */
  files: number;
  components: DiscoveredComponent[];
  problems: DiscoverProblem[];
  /** `dependencies` of the folder's root package.json, exactly as written there. */
  dependencies: Record<string, string>;
  /** What the user should know but need not fix, e.g. a Tailwind major other than the shadcn pack's. */
  warnings: string[];
}

export interface SourceRouteOptions {
  repository: ProjectRepository;
  files: ProjectFiles;
  /** Defaults to DEFAULT_SOURCE_LIMITS. */
  limits?: SourceLimits;
  /**
   * Work on one project's sources runs one task at a time under the project
   * id (`sourceLockKey`). Share it with other routes that read the sources.
   */
  locks?: KeyedQueue;
}

/** The `KeyedQueue` key under which a project's sources are written and read. */
export const sourceLockKey = (projectId: string): string => projectId.toLowerCase();

/** Runs tasks with the same key one after another, in arrival order. */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}

const STATUS: Record<ZipProblem['error'], number> = {
  INVALID_ZIP: 400,
  UNSAFE_ZIP_ENTRY: 400,
  SOURCE_TOO_LARGE: 413,
};

const projectNotFound = (reply: FastifyReply) =>
  reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
const invalidName = (reply: FastifyReply) => reply.code(400).send({ error: 'INVALID_SOURCE_NAME' });

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Regular files under `dir`, at any depth. */
async function countFiles(dir: string): Promise<number> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).length;
}

/**
 * The Tailwind major warning for a package.json that asks for `tailwindcss`,
 * else none. `devDependencies` counts only when `dependencies` has no range
 * that names a major (`latest`).
 */
function tailwindWarnings(packageJson: object): string[] {
  const { dependencies, devDependencies } = packageJson as Record<string, unknown>;
  for (const field of [dependencies, devDependencies]) {
    if (typeof field !== 'object' || field === null || !Object.hasOwn(field, 'tailwindcss')) {
      continue;
    }
    const range = (field as Record<string, unknown>)['tailwindcss'];
    if (typeof range !== 'string' || !hasTailwindMajor(range)) continue;
    const warning = tailwindMajorWarning(range, TAILWIND_VERSION);
    return warning === undefined ? [] : [warning];
  }
  return [];
}

/**
 * `dependencies` of `dir/package.json`; {} when there is none, {} and a
 * problem when it is broken. Adds what tailwindWarnings says to `warnings`.
 */
async function readDependencies(
  dir: string,
  file: string,
  problems: DiscoverProblem[],
  warnings: string[],
): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readFile(path.join(dir, 'package.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    problems.push({ file, message: `읽을 수 없습니다: ${errorText(error)}` });
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    problems.push({ file, message: `JSON 형식이 아닙니다: ${errorText(error)}` });
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    problems.push({ file, message: 'JSON 객체가 아닙니다' });
    return {};
  }
  warnings.push(...tailwindWarnings(parsed));
  const dependencies = (parsed as { dependencies?: unknown }).dependencies;
  if (dependencies === undefined) return {};
  if (
    typeof dependencies !== 'object' ||
    dependencies === null ||
    Array.isArray(dependencies) ||
    Object.values(dependencies).some((value) => typeof value !== 'string')
  ) {
    problems.push({ file, message: 'dependencies가 "이름: 버전 문자열" 객체가 아닙니다' });
    return {};
  }
  return dependencies as Record<string, string>;
}

/** Root-relative tsconfig of source `name`: its own `@/` paths, not the project's. */
export const sourceTsconfig = (name: string): string => `${VENDOR_DIR}/${name}/tsconfig.json`;

/**
 * Discovers the stored source folder `name` of project `id` (with the
 * source's own tsconfig); a discovery crash is a problem, not a 500.
 */
export async function inspectSource(
  files: ProjectFiles,
  id: string,
  name: string,
  written?: number,
): Promise<SourceResult> {
  const root = files.root(id);
  const relDir = `${VENDOR_DIR}/${name}`;
  const dir = path.join(root, ...relDir.split('/'));
  const problems: DiscoverProblem[] = [];
  let components: DiscoveredComponent[] = [];
  try {
    const result = await discover({
      root,
      include: [`${relDir}/**/*.tsx`],
      category: name,
      tsconfig: sourceTsconfig(name),
    });
    components = result.components;
    problems.push(...result.problems);
  } catch (error) {
    problems.push({ file: '.', message: `탐지하지 못했습니다: ${errorText(error)}` });
  }
  const warnings: string[] = [];
  const dependencies = await readDependencies(dir, `${relDir}/package.json`, problems, warnings);
  return {
    name,
    files: written ?? (await countFiles(dir)),
    components,
    problems,
    dependencies,
    warnings,
  };
}

/**
 * Upload (zip → `src/vendor/<name>` → component discovery) and the reads
 * that go with it. Registered in its own scope so the `application/zip`
 * parser and the body-limit answer apply to these routes only.
 */
export function registerSourceRoutes(app: FastifyInstance, options: SourceRouteOptions): void {
  const { repository, files } = options;
  const limits = options.limits ?? DEFAULT_SOURCE_LIMITS;
  const queue = options.locks ?? new KeyedQueue();

  const projectExists = async (id: string): Promise<boolean> =>
    isProjectId(id) && (await repository.getProject(id)) !== null;

  const inspect = (id: string, name: string, written?: number): Promise<SourceResult> =>
    inspectSource(files, id, name, written);

  app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/zip',
      { parseAs: 'buffer', bodyLimit: limits.compressedBytes },
      (_request, body, done) => done(null, body),
    );
    scope.setErrorHandler((error: { code?: string }, _request, reply) => {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.code(413).send({ error: 'SOURCE_TOO_LARGE', limit: 'compressed' });
      }
      // Everything else gets the app's usual answer.
      throw error;
    });

    scope.post<{ Params: { id: string; name: string } }>(
      '/projects/:id/sources/:name',
      { bodyLimit: limits.compressedBytes },
      async (request, reply) => {
        const { id, name } = request.params;
        if (!(await projectExists(id))) return projectNotFound(reply);
        if (!SOURCE_NAME.test(name)) return invalidName(reply);
        const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        return queue.run(sourceLockKey(id), async () => {
          const temp = await files.tempDir(id);
          let written: number;
          try {
            written = (await extractZip(bytes, temp, limits)).files;
            await files.replaceDir(id, `${VENDOR_DIR}/${name}`, temp);
          } catch (error) {
            await rm(temp, { recursive: true, force: true });
            if (error instanceof ZipRejected) {
              return reply.code(STATUS[error.problem.error]).send(error.problem);
            }
            throw error;
          }
          return inspect(id, name, written);
        });
      },
    );

    scope.get<{ Params: { id: string } }>('/projects/:id/sources', async (request, reply) => {
      const { id } = request.params;
      if (!(await projectExists(id))) return projectNotFound(reply);
      const names = await files.list(id, VENDOR_DIR);
      return { sources: names.filter((name) => SOURCE_NAME.test(name)) };
    });

    scope.get<{ Params: { id: string; name: string } }>(
      '/projects/:id/sources/:name/discover',
      async (request, reply) => {
        const { id, name } = request.params;
        if (!(await projectExists(id))) return projectNotFound(reply);
        if (!SOURCE_NAME.test(name)) return invalidName(reply);
        return queue.run(sourceLockKey(id), async () => {
          if (!(await files.list(id, VENDOR_DIR)).includes(name)) {
            return reply.code(404).send({ error: 'SOURCE_NOT_FOUND' });
          }
          return inspect(id, name);
        });
      },
    );
  });
}
