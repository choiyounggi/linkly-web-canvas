// Gathers the source files a set of components needs, for the project pack:
// from each start file, every file it imports inside the source folder, and
// the npm packages it imports. Files are only read; the copies returned have
// their `@/` imports rewritten as relative ones, because the exported
// project's `@/` points at its own `src/`, not at the source repo's.

import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isPackSourcePath, SHARED_MODULES } from '@linkly/registry';
import { ts } from 'ts-morph';
import { readPaths, tsconfigPath } from './discover';

export interface CollectSourcesOptions {
  /** Absolute path of the project root (the folder that holds `src/vendor/<name>`). */
  root: string;
  /** Root-relative source folder, e.g. `src/vendor/acme`. Nothing outside it is collected. */
  sourceDir: string;
  /** Root-relative files to start from (the components' files). */
  entries: string[];
  /** `dependencies` of the source's package.json: the packages its files may import. */
  dependencies: Readonly<Record<string, string>>;
  /** Root-relative tsconfig whose `paths['@/*']` resolves `@/`. Default `<sourceDir>/tsconfig.json`. */
  tsconfig?: string;
}

export interface CollectedSources {
  /** Root-relative path → content (with `@/` imports rewritten), keys sorted. */
  files: Record<string, string>;
  /** npm package → range from `dependencies`, keys sorted. Shared modules are left out. */
  packages: Record<string, string>;
}

export type SourceCollectErrorCode = 'UNSUPPORTED_SOURCE_FILE' | 'UNKNOWN_DEPENDENCY';

/**
 * Why a file cannot be part of a pack:
 * - `not-found`: the import resolves to no file
 * - `outside-source`: it resolves outside the source folder
 * - `file-type`: the file is not `.ts`, `.tsx` or `.css`
 * - `css-import`: a `.css` file uses `@import`
 * - `file-name`: the path has characters a pack source path may not have
 * - `empty-file`: the file is empty (a pack source file may not be)
 * - `unsupported-specifier`: an `@/` import written with escapes, which cannot be
 *   rewritten, or a path of `react`/`react-dom` that is not a shared module (`react-dom/server`)
 */
export type UnsupportedSourceReason =
  | 'not-found'
  | 'outside-source'
  | 'file-type'
  | 'css-import'
  | 'file-name'
  | 'empty-file'
  | 'unsupported-specifier';

export class SourceCollectError extends Error {
  readonly code: SourceCollectErrorCode;
  /** Root-relative file that holds the import (or the start file itself). */
  readonly file: string;
  readonly specifier?: string;
  readonly package?: string;
  readonly reason?: UnsupportedSourceReason;

  constructor(
    code: SourceCollectErrorCode,
    details: {
      file: string;
      specifier?: string;
      package?: string;
      reason?: UnsupportedSourceReason;
    },
  ) {
    const what =
      code === 'UNKNOWN_DEPENDENCY'
        ? `${details.package ?? ''} is not in dependencies`
        : `${details.specifier ?? ''}: ${details.reason ?? ''}`;
    super(`${details.file}: ${what}`);
    this.name = 'SourceCollectError';
    this.code = code;
    this.file = details.file;
    if (details.specifier !== undefined) this.specifier = details.specifier;
    if (details.package !== undefined) this.package = details.package;
    if (details.reason !== undefined) this.reason = details.reason;
  }
}

const ALLOWED_FILE = /\.(tsx|ts|css)$/;
const REWRITTEN_EXTENSION = /\.tsx?$/;
/** Specifiers the canvas provides; only these exact ones, no other path of their packages. */
const SHARED_SPECIFIERS: ReadonlySet<string> = new Set(SHARED_MODULES);
const SHARED_PACKAGES: ReadonlySet<string> = new Set(SHARED_MODULES.map((s) => s.split('/')[0]!));

/** `@scope/name` or `name`: the package an import specifier names. */
function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

const isRelative = (specifier: string): boolean =>
  specifier === '.' ||
  specifier === '..' ||
  specifier.startsWith('./') ||
  specifier.startsWith('../');

const isAlias = (specifier: string): boolean => specifier.startsWith('@/');

/** `.css` text without its comments still holds `@import`. */
const hasCssImport = (text: string): boolean =>
  /@import\b/i.test(text.replace(/\/\*[\s\S]*?\*\//g, ''));

/** A normalized root-relative folder; throws a TypeError for anything else. */
function sourceDirPath(sourceDir: string): string {
  const normalized = typeof sourceDir === 'string' ? path.posix.normalize(sourceDir) : '';
  if (
    normalized === '' ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    path.posix.isAbsolute(normalized) ||
    sourceDir.includes('\\')
  ) {
    throw new TypeError(`sourceDir는 root 안의 상대 경로여야 합니다: ${JSON.stringify(sourceDir)}`);
  }
  return normalized.replace(/\/$/, '');
}

/**
 * Every file the components at `entries` need inside `sourceDir`, with their
 * `@/` imports rewritten, and the packages they import. Throws
 * `SourceCollectError` for an import it cannot follow or a package missing
 * from `dependencies`, and a TypeError for a bad `root` or `sourceDir`.
 */
export async function collectSources(options: CollectSourcesOptions): Promise<CollectedSources> {
  const { root, dependencies } = options;
  if (typeof root !== 'string' || !path.isAbsolute(root)) {
    throw new TypeError(`root는 절대 경로여야 합니다: ${JSON.stringify(root)}`);
  }
  const sourceDir = sourceDirPath(options.sourceDir);
  const tsconfig = tsconfigPath(options.tsconfig ?? `${sourceDir}/tsconfig.json`);
  const realRoot = await realpath(root).catch(() => undefined);
  if (realRoot === undefined || !(await lstat(realRoot)).isDirectory()) {
    throw new Error(`root 폴더가 없습니다: ${root}`);
  }

  const aliasTarget =
    (await readPaths(realRoot, tsconfig))?.['@/*']?.[0]?.replace(/^\//, '') ?? `${sourceDir}/src/*`;
  const inside = (file: string): boolean => file.startsWith(`${sourceDir}/`);

  /** A regular file at root-relative `file`, not reached through a link. */
  const isFile = async (file: string): Promise<boolean> => {
    const full = path.join(realRoot, ...file.split('/'));
    const info = await lstat(full).catch(() => undefined);
    if (info === undefined || !info.isFile()) return false;
    // Also catches a wrong letter case on a case-insensitive disk.
    return (await realpath(full).catch(() => undefined)) === full;
  };

  /** The file `base` names (as is, then `.tsx`, `.ts`, `/index.tsx`, `/index.ts`). */
  const resolve = async (from: string, specifier: string, written: string): Promise<string> => {
    const fail = (reason: UnsupportedSourceReason) =>
      new SourceCollectError('UNSUPPORTED_SOURCE_FILE', { file: from, specifier, reason });
    // A folder import (`./`, `../`, `@/components/`) names the folder itself.
    const base = written.replace(/\/+$/, '');
    if (
      base === '' ||
      base === '.' ||
      base === '..' ||
      base.startsWith('../') ||
      (!inside(base) && base !== sourceDir)
    ) {
      throw fail('outside-source');
    }
    const candidates = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`];
    for (const candidate of candidates.filter(inside)) {
      if (!(await isFile(candidate))) continue;
      if (!ALLOWED_FILE.test(candidate)) throw fail('file-type');
      return candidate;
    }
    throw fail('not-found');
  };

  const files = new Map<string, string>();
  const packages = new Map<string, string>();
  const pending: string[] = [];
  const seen = new Set<string>();
  const enqueue = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    pending.push(file);
  };

  for (const entry of options.entries) {
    const base = path.posix.normalize(entry);
    enqueue(await resolve(entry, entry, base));
  }

  while (pending.length > 0) {
    const file = pending.shift()!;
    if (!isPackSourcePath(file)) {
      throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
        file,
        specifier: file,
        reason: 'file-name',
      });
    }
    const text = await readFile(path.join(realRoot, ...file.split('/')), 'utf8');
    if (text.length === 0) {
      throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
        file,
        specifier: file,
        reason: 'empty-file',
      });
    }
    if (file.endsWith('.css')) {
      if (hasCssImport(text)) {
        throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
          file,
          specifier: '@import',
          reason: 'css-import',
        });
      }
      files.set(file, text);
      continue;
    }

    const edits: { start: number; end: number; text: string }[] = [];
    const dir = path.posix.dirname(file);
    for (const { fileName: specifier, pos } of ts.preProcessFile(text, true, true).importedFiles) {
      if (isRelative(specifier)) {
        enqueue(await resolve(file, specifier, path.posix.join(dir, specifier)));
      } else if (isAlias(specifier)) {
        const base = path.posix.normalize(aliasTarget.replace('*', specifier.slice(2)));
        const target = await resolve(file, specifier, base);
        enqueue(target);
        // `pos` is the opening quote; the text after it must be the specifier as written.
        const quote = text[pos];
        const start = pos + 1;
        const end = start + specifier.length;
        if (
          (quote !== "'" && quote !== '"' && quote !== '`') ||
          text.slice(start, end) !== specifier ||
          text[end] !== quote
        ) {
          throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
            file,
            specifier,
            reason: 'unsupported-specifier',
          });
        }
        let relative = path.posix.relative(dir, target).replace(REWRITTEN_EXTENSION, '');
        if (!relative.startsWith('../')) relative = `./${relative}`;
        edits.push({ start, end, text: relative });
      } else if (specifier.startsWith('/')) {
        throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
          file,
          specifier,
          reason: 'outside-source',
        });
      } else {
        if (SHARED_SPECIFIERS.has(specifier)) continue;
        const name = packageOf(specifier);
        // Only the exact shared modules come from the canvas; `react-dom/server` and the like do not.
        if (SHARED_PACKAGES.has(name)) {
          throw new SourceCollectError('UNSUPPORTED_SOURCE_FILE', {
            file,
            specifier,
            reason: 'unsupported-specifier',
          });
        }
        const range = Object.hasOwn(dependencies, name) ? dependencies[name] : undefined;
        if (typeof range !== 'string') {
          throw new SourceCollectError('UNKNOWN_DEPENDENCY', { file, package: name });
        }
        packages.set(name, range);
      }
    }
    let copy = text;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      copy = copy.slice(0, edit.start) + edit.text + copy.slice(edit.end);
    }
    files.set(file, copy);
  }

  const sorted = <V>(map: Map<string, V>): Record<string, V> =>
    Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { files: sorted(files), packages: sorted(packages) };
}
