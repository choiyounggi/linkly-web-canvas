// POST /projects/:id/pack/builds: the components the user picked from the
// project's uploaded sources become a project pack build. The server
// discovers the sources again and gathers their files itself; the request
// only names components and overrides a few manifest fields.

import { collectSources, SourceCollectError } from '@linkly/importer';
import { sizeSchema } from '@linkly/ir';
import {
  componentManifestSchema,
  type ComponentManifest,
  type RegisteredComponent,
} from '@linkly/registry';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ProjectRepository } from '../projects/repository';
import { isProjectId, type ProjectFiles } from '../sources/project-files';
import {
  inspectSource,
  KeyedQueue,
  SOURCE_NAME,
  sourceLockKey,
  sourceTsconfig,
  VENDOR_DIR,
  type SourceResult,
} from '../sources/routes';
import { projectJobId, type ProjectPackDraft } from './project';
import type { PackBuildQueue } from './queue';

/** Largest accepted request body. */
export const PROJECT_PACK_BODY_LIMIT = 256 * 1024;

/** Most the gathered source files of one build may hold. */
export const PACK_SOURCE_LIMITS = { bytes: 2 * 1024 * 1024, files: 500 } as const;

export interface ProjectPackRouteOptions {
  repository: ProjectRepository;
  files: ProjectFiles;
  /** Absent when REDIS_URL is not set: the route answers 503. */
  queue?: PackBuildQueue | undefined;
  /** The source routes' locks, so a build never reads a half-replaced upload. */
  locks: KeyedQueue;
}

const componentSchema = z.strictObject({
  source: z.string().regex(SOURCE_NAME, 'must be a source name'),
  file: z.string().min(1).max(1024),
  name: z.string().min(1).max(200),
  label: z.string().max(200).optional(),
  category: z.string().max(200),
  defaultSize: z.strictObject({ width: sizeSchema, height: sizeSchema }),
  hiddenProps: z.array(z.string().max(200)).max(200).optional(),
});
const bodySchema = z.strictObject({ components: z.array(componentSchema).min(1).max(200) });

type RequestedComponent = z.infer<typeof componentSchema>;

const issuesText = (issues: readonly { path: PropertyKey[]; message: string }[]): string =>
  issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');

const invalidRequest = (reply: FastifyReply, message: string) =>
  reply.code(400).send({ error: 'INVALID_REQUEST', message });

/** Answers the route returns before queueing, by HTTP status and body. */
class Refusal {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {}
}

/** The discovered manifest with the request's overrides, or a Refusal. */
function overridden(
  requested: RequestedComponent,
  inspected: SourceResult,
): ComponentManifest | Refusal {
  const { source, file, name } = requested;
  const found = inspected.components.find(
    (component) => component.file === file && component.manifest.name === name,
  );
  if (found === undefined) {
    return new Refusal(400, { error: 'COMPONENT_NOT_FOUND', source, file, name });
  }
  const props = { ...found.manifest.props };
  // A name listed twice is hidden once.
  for (const prop of new Set(requested.hiddenProps ?? [])) {
    if (!Object.hasOwn(props, prop)) {
      return new Refusal(400, { error: 'INVALID_HIDDEN_PROP', name, prop });
    }
    delete props[prop];
  }
  const manifest: ComponentManifest = {
    ...found.manifest,
    category: requested.category,
    defaultSize: requested.defaultSize,
    props,
  };
  if (requested.label === '') delete manifest.label;
  else if (requested.label !== undefined) manifest.label = requested.label;
  const parsed = componentManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return new Refusal(400, {
      error: 'INVALID_REQUEST',
      message: `${name}: ${issuesText(parsed.error.issues)}`,
    });
  }
  return parsed.data;
}

/** The SourceCollectError as the API's answer. */
function collectRefusal(error: SourceCollectError): Refusal {
  if (error.code === 'UNKNOWN_DEPENDENCY') {
    return new Refusal(400, { error: error.code, file: error.file, package: error.package });
  }
  return new Refusal(400, {
    error: error.code,
    file: error.file,
    specifier: error.specifier,
    reason: error.reason,
  });
}

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function registerProjectPackRoutes(
  app: FastifyInstance,
  options: ProjectPackRouteOptions,
): void {
  const { repository, files, queue, locks } = options;

  /** Steps ③–⑥: discover again, override, check names, gather the files. */
  const draftOf = async (
    id: string,
    requested: RequestedComponent[],
  ): Promise<ProjectPackDraft | Refusal> => {
    const present = await files.list(id, VENDOR_DIR);
    const inspected = new Map<string, SourceResult>();
    for (const name of [...new Set(requested.map((c) => c.source))].sort(byKey)) {
      if (!present.includes(name))
        return new Refusal(404, { error: 'SOURCE_NOT_FOUND', source: name });
      inspected.set(name, await inspectSource(files, id, name));
    }

    const components: RegisteredComponent<null>[] = [];
    for (const component of requested) {
      const manifest = overridden(component, inspected.get(component.source)!);
      if (manifest instanceof Refusal) return manifest;
      components.push({ component: null, manifest });
    }
    const names = new Set<string>();
    for (const { manifest } of components) {
      if (names.has(manifest.name)) {
        return new Refusal(400, { error: 'DUPLICATE_COMPONENT_NAME', name: manifest.name });
      }
      names.add(manifest.name);
    }

    const gathered: Record<string, string> = {};
    const ranges = new Map<string, { range: string; source: string }>();
    for (const [name, result] of inspected) {
      const entries = [
        ...new Set(requested.filter((c) => c.source === name).map((c) => c.file)),
      ].sort(byKey);
      let collected;
      try {
        collected = await collectSources({
          root: files.root(id),
          sourceDir: `${VENDOR_DIR}/${name}`,
          entries,
          dependencies: result.dependencies,
          tsconfig: sourceTsconfig(name),
        });
      } catch (error) {
        if (error instanceof SourceCollectError) return collectRefusal(error);
        throw error;
      }
      Object.assign(gathered, collected.files);
      for (const [pkg, range] of Object.entries(collected.packages)) {
        const other = ranges.get(pkg);
        if (other !== undefined && other.range !== range) {
          return new Refusal(400, {
            error: 'INVALID_REQUEST',
            message: `sources ${other.source} and ${name} need ${pkg} at different ranges: ${other.range} and ${range}`,
          });
        }
        ranges.set(pkg, { range, source: name });
      }
    }
    const paths = Object.keys(gathered).sort(byKey);
    if (paths.length > PACK_SOURCE_LIMITS.files) {
      return new Refusal(413, { error: 'PACK_SOURCE_TOO_LARGE', limit: 'files' });
    }
    const bytes = paths.reduce((sum, path) => sum + Buffer.byteLength(gathered[path]!, 'utf8'), 0);
    if (bytes > PACK_SOURCE_LIMITS.bytes) {
      return new Refusal(413, { error: 'PACK_SOURCE_TOO_LARGE', limit: 'bytes' });
    }

    return {
      components: components.sort((a, b) => byKey(a.manifest.name, b.manifest.name)),
      files: Object.fromEntries(paths.map((path) => [path, gathered[path]!])),
      ranges: Object.fromEntries(
        [...ranges].sort(([a], [b]) => byKey(a, b)).map(([pkg, { range }]) => [pkg, range]),
      ),
    };
  };

  app.register(async (scope) => {
    // A body that is not JSON at all gets the contract's answer too.
    scope.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
      if (error.statusCode === 400 && error.code?.startsWith('FST_ERR_CTP') === true) {
        return invalidRequest(reply, 'the body is not valid JSON');
      }
      throw error;
    });

    scope.post<{ Params: { id: string } }>(
      '/projects/:id/pack/builds',
      { bodyLimit: PROJECT_PACK_BODY_LIMIT },
      async (request, reply) => {
        if (queue === undefined) return reply.code(503).send({ error: 'PACK_BUILDS_DISABLED' });
        const body = bodySchema.safeParse(request.body);
        if (!body.success) return invalidRequest(reply, issuesText(body.error.issues));
        const { id } = request.params;
        if (!isProjectId(id) || (await repository.getProject(id)) === null) {
          return reply.code(404).send({ error: 'PROJECT_NOT_FOUND' });
        }
        const draft = await locks.run(sourceLockKey(id), () => draftOf(id, body.data.components));
        if (draft instanceof Refusal) return reply.code(draft.status).send(draft.body);
        const jobId = projectJobId(id, draft);
        await queue.enqueue(jobId, { kind: 'project', draft });
        return reply.code(202).send({ jobId, state: 'queued' as const });
      },
    );
  });
}
