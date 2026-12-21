// Finds the components of an existing repo and drafts a manifest for each one.
// The repo's code is never run: files are read from disk into an in-memory
// TypeScript project and only analysed. Nothing outside `root` is read, nor
// node_modules, dist, .git or anything behind a symbolic link.

import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { type ComponentManifest, componentManifestSchema } from '@linkly/registry';
import { Project, type SourceFile, ts } from 'ts-morph';
import { buildManifest, findComponents } from './components';
import { readConfig } from './config';
import { globToRegExp, matchesAny } from './glob';

export interface DiscoverOptions {
  /** Absolute path of the repo. */
  root: string;
  /** Root-relative globs of the files to search. Default `['src/components/**\/*.tsx']`. */
  include?: string[];
  /** Palette category of every discovered component. Default `'프로젝트'`. */
  category?: string;
  /**
   * Root-relative path of the tsconfig whose `paths` (and the configs it
   * extends) resolve imports such as `@/types`. Default `tsconfig.json`.
   */
  tsconfig?: string;
}

export interface DiscoverProblem {
  /** Root-relative path, or `.` for the repo as a whole. */
  file: string;
  message: string;
}

export interface DiscoveredComponent {
  /** Root-relative path of the file the manifest came from. */
  file: string;
  manifest: ComponentManifest;
  /** Props left out of the manifest, each with the reason. */
  hidden: { prop: string; reason: string }[];
}

export interface DiscoverResult {
  /** Sorted by file, then export name. Every manifest passes componentManifestSchema. */
  components: DiscoveredComponent[];
  problems: DiscoverProblem[];
  /** `config` when linkly.components.ts was read instead of the props types. */
  source: 'config' | 'types';
}

const DEFAULT_INCLUDE = ['src/components/**/*.tsx'];
const DEFAULT_CATEGORY = '프로젝트';
const CONFIG_FILE = 'linkly.components.ts';
const TSCONFIG_FILE = 'tsconfig.json';
const MAX_FILES = 500;
const MAX_BYTES = 1024 * 1024;
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git']);
const SOURCE_FILE = /\.tsx?$/;

const TOO_BIG = '파일이 너무 큽니다(1 MB 초과)';

interface RepoFile {
  /** Root-relative, `/`-separated. */
  path: string;
  size: number;
}

const toPosix = (relative: string): string => relative.split(path.sep).join('/');

/** `EACCES` for a file system error, else the error's text. */
const errorCode = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : String(error);

const unreadable = (error: unknown): string => `읽을 수 없습니다: ${errorCode(error)}`;
const failure = (error: unknown): string =>
  `분석하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;

/**
 * Every .ts/.tsx file under `root`, sorted, skipping ignored folders and
 * symbolic links. A folder or file that cannot be read (no permission,
 * removed meanwhile) goes to `problems` and the walk goes on.
 */
async function walk(root: string, problems: DiscoverProblem[]): Promise<RepoFile[]> {
  const files: RepoFile[] = [];
  const relative = (full: string): string => toPosix(path.relative(root, full)) || '.';
  const visit = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      problems.push({ file: relative(dir), message: unreadable(error) });
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) await visit(full);
      } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
        try {
          const { size } = await lstat(full);
          files.push({ path: relative(full), size });
        } catch (error) {
          problems.push({ file: relative(full), message: unreadable(error) });
        }
      }
    }
  };
  await visit(root);
  return files.sort((a, b) => compare(a.path, b.path));
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A regular file at `relative` under `root` (a real path), at most MAX_BYTES,
 * or why not. undefined when the file or any folder on the way is a link.
 */
async function readRepoFile(
  root: string,
  relative: string,
): Promise<{ text: string } | { tooBig: true } | { error: string } | undefined> {
  const full = path.join(root, relative);
  const info = await lstat(full).catch(() => undefined);
  if (info === undefined || !info.isFile()) return undefined;
  if ((await realpath(full).catch(() => undefined)) !== full) return undefined;
  if (info.size > MAX_BYTES) return { tooBig: true };
  try {
    return { text: await readFile(full, 'utf8') };
  } catch (error) {
    return { error: unreadable(error) };
  }
}

/**
 * `tsconfig` as a normalized root-relative path; throws a TypeError for an
 * absolute path, one that leaves root, or an empty one.
 */
export function tsconfigPath(tsconfig: string | undefined): string {
  if (tsconfig === undefined) return TSCONFIG_FILE;
  const normalized = typeof tsconfig === 'string' ? path.posix.normalize(tsconfig) : '';
  if (
    normalized === '' ||
    normalized === '.' ||
    path.posix.isAbsolute(normalized) ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    tsconfig.includes('\\')
  ) {
    throw new TypeError(`tsconfig는 root 안의 상대 경로여야 합니다: ${JSON.stringify(tsconfig)}`);
  }
  return normalized;
}

/**
 * `compilerOptions.paths` of the root-relative `tsconfig` (and of the configs
 * it extends by a relative path inside root), with every target made absolute
 * in the in-memory project. Nothing else in the config is used. `root` must
 * be a real path.
 */
export async function readPaths(
  root: string,
  tsconfig: string = TSCONFIG_FILE,
): Promise<Record<string, string[]> | undefined> {
  const chain: { dir: string; options: Record<string, unknown> }[] = [];
  const seen = new Set<string>();
  const load = async (relative: string): Promise<void> => {
    if (seen.has(relative)) return;
    seen.add(relative);
    const file = await readRepoFile(root, relative);
    if (file === undefined || !('text' in file)) return;
    const { config, error } = ts.parseConfigFileTextToJson(relative, file.text);
    if (error !== undefined || typeof config !== 'object' || config === null) return;
    const dir = path.posix.dirname(relative);
    const extendsValue: unknown = config.extends;
    const bases =
      typeof extendsValue === 'string'
        ? [extendsValue]
        : Array.isArray(extendsValue)
          ? extendsValue
          : [];
    for (const base of bases) {
      if (typeof base !== 'string' || !(base.startsWith('./') || base.startsWith('../'))) continue;
      const target = path.posix.normalize(path.posix.join(dir, base));
      if (target.startsWith('..')) continue;
      const withJson =
        target.endsWith('.json') || (await readRepoFile(root, target)) !== undefined
          ? target
          : `${target}.json`;
      await load(withJson);
    }
    const options: unknown = config.compilerOptions;
    chain.push({
      dir,
      options:
        typeof options === 'object' && options !== null ? (options as Record<string, unknown>) : {},
    });
  };
  await load(tsconfig);

  let paths: Record<string, unknown> | undefined;
  let pathsDir = '.';
  let baseUrl: string | undefined;
  for (const { dir, options } of chain) {
    if (typeof options['paths'] === 'object' && options['paths'] !== null) {
      paths = options['paths'] as Record<string, unknown>;
      pathsDir = dir;
    }
    if (typeof options['baseUrl'] === 'string') baseUrl = path.posix.join(dir, options['baseUrl']);
  }
  if (paths === undefined) return undefined;
  const base = baseUrl ?? pathsDir;
  const out: Record<string, string[]> = {};
  for (const [key, targets] of Object.entries(paths)) {
    if (!Array.isArray(targets)) continue;
    const inside = targets
      .filter((target): target is string => typeof target === 'string')
      .map((target) => path.posix.normalize(path.posix.join(base, target)))
      .filter((target) => !target.startsWith('..'))
      .map((target) => `/${target}`);
    if (inside.length > 0) out[key] = inside;
  }
  return out;
}

function createProject(paths: Record<string, string[]> | undefined): Project {
  return new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...(paths === undefined ? {} : { paths }),
    },
  });
}

/** `3번째 줄: '}' expected.` for the first syntax error of `file`, or undefined. */
function firstSyntaxError(project: Project, file: SourceFile): string | undefined {
  const [first] = project.getProgram().getSyntacticDiagnostics(file);
  if (first === undefined) return undefined;
  const message = ts.flattenDiagnosticMessageText(first.compilerObject.messageText, ' ');
  return `${first.getLineNumber() ?? 1}번째 줄: ${message}`;
}

/** `@/components/Button` for `src/components/Button.tsx`; `/index` is dropped too. */
function importPathOf(file: string): string {
  const stem = file.replace(/^src\//, '').replace(/\.tsx?$/, '');
  return `@/${stem === 'index' ? '' : stem.replace(/\/index$/, '')}`;
}

const formatIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string =>
  issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');

interface Draft extends DiscoveredComponent {
  sortKey: string;
}

/** Keeps drafts whose manifest passes the schema and whose name is new, in file → export order. */
function finish(drafts: Draft[], problems: DiscoverProblem[]): DiscoveredComponent[] {
  drafts.sort((a, b) => compare(a.file, b.file) || compare(a.sortKey, b.sortKey));
  const firstFile = new Map<string, string>();
  const components: DiscoveredComponent[] = [];
  for (const { file, manifest, hidden } of drafts) {
    const parsed = componentManifestSchema.safeParse(manifest);
    if (!parsed.success) {
      problems.push({
        file,
        message: `${manifest.name}: 매니페스트가 규칙에 맞지 않습니다 — ${formatIssues(parsed.error.issues)}`,
      });
      continue;
    }
    const earlier = firstFile.get(manifest.name);
    if (earlier !== undefined) {
      problems.push({
        file,
        message: `이름 겹침: ${manifest.name}은(는) ${earlier}에도 있어 뺐습니다`,
      });
      continue;
    }
    firstFile.set(manifest.name, file);
    components.push({ file, manifest: parsed.data, hidden });
  }
  return components;
}

const sortProblems = (problems: DiscoverProblem[]): DiscoverProblem[] =>
  problems.sort((a, b) => compare(a.file, b.file));

/** The config's result; any failure while reading it is one problem and no components. */
function fromConfig(read: { text: string } | { tooBig: true } | { error: string }): DiscoverResult {
  const failed = (message: string): DiscoverResult => ({
    components: [],
    problems: [{ file: CONFIG_FILE, message }],
    source: 'config',
  });
  if ('tooBig' in read) return failed(TOO_BIG);
  if ('error' in read) return failed(read.error);
  try {
    return configResult(read.text);
  } catch (error) {
    return failed(`읽는 중 오류가 났습니다: ${String(error)}`);
  }
}

function configResult(text: string): DiscoverResult {
  const problems: DiscoverProblem[] = [];
  const project = createProject(undefined);
  const file = project.createSourceFile(`/${CONFIG_FILE}`, text);
  const syntaxError = firstSyntaxError(project, file);
  if (syntaxError !== undefined) {
    return {
      components: [],
      problems: [{ file: CONFIG_FILE, message: syntaxError }],
      source: 'config',
    };
  }
  const read = readConfig(file);
  for (const message of read.problems) problems.push({ file: CONFIG_FILE, message });
  const drafts: Draft[] = [];
  for (const entry of read.entries) {
    const parsed = componentManifestSchema.safeParse(entry.value);
    if (!parsed.success) {
      const label = `${entry.index}번째 항목${entry.identifier === undefined ? '' : `(${entry.identifier})`}`;
      problems.push({
        file: CONFIG_FILE,
        message: `${label}: 매니페스트가 규칙에 맞지 않습니다 — ${formatIssues(parsed.error.issues)}`,
      });
      continue;
    }
    const manifest = parsed.data;
    drafts.push({
      file: CONFIG_FILE,
      manifest,
      hidden: [],
      sortKey: manifest.exportName ?? manifest.name,
    });
  }
  const components = finish(drafts, problems);
  return { components, problems: sortProblems(problems), source: 'config' };
}

async function fromTypes(
  root: string,
  include: string[],
  category: string,
  tsconfig: string,
): Promise<DiscoverResult> {
  const problems: DiscoverProblem[] = [];
  const files = await walk(root, problems);
  const patterns = include.map(globToRegExp);
  const matched = files.filter((file) => matchesAny(file.path, patterns));
  if (matched.length > MAX_FILES) {
    problems.push({
      file: '.',
      message: `검사할 파일이 ${MAX_FILES}개를 넘어 앞 ${MAX_FILES}개만 검사했습니다(전체 ${matched.length}개)`,
    });
  }
  const targets: RepoFile[] = [];
  for (const file of matched.slice(0, MAX_FILES)) {
    if (file.size > MAX_BYTES) problems.push({ file: file.path, message: TOO_BIG });
    else targets.push(file);
  }
  if (targets.length === 0)
    return { components: [], problems: sortProblems(problems), source: 'types' };

  const matchedPaths = new Set(matched.map((file) => file.path));
  const supporting = files.filter((file) => !matchedPaths.has(file.path) && file.size <= MAX_BYTES);
  if (supporting.length > MAX_FILES) {
    problems.push({
      file: '.',
      message: `타입을 찾을 파일이 ${MAX_FILES}개를 넘어 앞 ${MAX_FILES}개만 읽었습니다(전체 ${supporting.length}개)`,
    });
  }

  const project = createProject(await readPaths(root, tsconfig));
  // Read again with the same checks: a file may have changed since the walk. A file
  // the parser cannot take (e.g. nested ten thousand brackets deep) is a problem, not a crash.
  const load = async (file: RepoFile): Promise<SourceFile | string> => {
    const read = await readRepoFile(root, file.path);
    if (read === undefined) return '파일을 읽지 못했습니다';
    if ('tooBig' in read) return TOO_BIG;
    if ('error' in read) return read.error;
    try {
      return project.createSourceFile(`/${file.path}`, read.text, { overwrite: true });
    } catch (error) {
      project.getSourceFile(`/${file.path}`)?.forget();
      return failure(error);
    }
  };
  for (const file of supporting.slice(0, MAX_FILES)) await load(file);
  const sources: { file: RepoFile; source: SourceFile }[] = [];
  for (const file of targets) {
    const source = await load(file);
    if (typeof source === 'string') problems.push({ file: file.path, message: source });
    else sources.push({ file, source });
  }

  const drafts: Draft[] = [];
  for (const { file, source } of sources) {
    try {
      const syntaxError = firstSyntaxError(project, source);
      if (syntaxError !== undefined) {
        problems.push({ file: file.path, message: syntaxError });
        continue;
      }
      const found = findComponents(source);
      const built = found.components.map((component) => ({
        file: file.path,
        ...buildManifest(component, importPathOf(file.path), category),
        sortKey: component.exportName ?? component.name,
      }));
      for (const message of found.problems) problems.push({ file: file.path, message });
      drafts.push(...built);
    } catch (error) {
      problems.push({ file: file.path, message: failure(error) });
    }
  }
  const components = finish(drafts, problems);
  return { components, problems: sortProblems(problems), source: 'types' };
}

/**
 * Drafts a manifest for every exported component under `root`: from
 * `linkly.components.ts` when the repo has one, else from the props types of
 * the files `include` matches. Rejects when `root` is not an absolute path
 * to a folder, `category` is blank or `tsconfig` is not a path inside root.
 */
export async function discover(options: DiscoverOptions): Promise<DiscoverResult> {
  const { root } = options;
  if (typeof root !== 'string' || !path.isAbsolute(root)) {
    throw new TypeError(`root는 절대 경로여야 합니다: ${JSON.stringify(root)}`);
  }
  const category = options.category ?? DEFAULT_CATEGORY;
  if (!/\S/.test(category)) throw new TypeError('category가 비어 있습니다');
  const tsconfig = tsconfigPath(options.tsconfig);
  // The real path, so a file is inside root exactly when its own real path starts with it.
  const realRoot = await realpath(root).catch(() => undefined);
  const info = realRoot === undefined ? undefined : await lstat(realRoot);
  if (realRoot === undefined || !info?.isDirectory())
    throw new Error(`root 폴더가 없습니다: ${root}`);

  const config = await readRepoFile(realRoot, CONFIG_FILE);
  if (config !== undefined) return fromConfig(config);
  return fromTypes(realRoot, options.include ?? DEFAULT_INCLUDE, category, tsconfig);
}
