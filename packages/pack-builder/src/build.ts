import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { PACK_FILES, packAdapterProblem, SHARED_MODULES, type PackAdapter } from '@linkly/registry';
import {
  BUILD_COMMAND,
  BUILD_TIMEOUT_MS,
  BUILDER_IMAGE,
  BUNDLE_START_MARKER,
  EXTRA_FORBIDDEN_PACKAGES,
} from './constants';
import { PackBuildError } from './errors';
import type { ContainerRunner } from './runner';
import type { PackStorage } from './storage';
import { cacheKey, storageKey, writeWorkFiles } from './workdir';

/** The same shape as `@linkly/ir`'s `PackRef`, which this package cannot import. */
export interface BuiltPackRef {
  version: string;
  adapter: string;
  sha256: string;
  cssSha256?: string;
}

export interface BuildPackDeps {
  runner: ContainerRunner;
  storage: PackStorage;
  /** Folder that holds one temporary work folder per build. */
  workRoot: string;
  log: (line: string) => void;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** npm packages whose files must not be bundle inputs. */
const FORBIDDEN_PACKAGES = [
  ...new Set([...SHARED_MODULES.map((s) => s.split('/')[0]!), ...EXTRA_FORBIDDEN_PACKAGES]),
];

/** Bundle inputs that come from a shared module's package (`node_modules/react/index.js`). */
export function bundledSharedInputs(inputs: Iterable<string>): string[] {
  return [...inputs].filter((input) =>
    FORBIDDEN_PACKAGES.some((name) =>
      new RegExp(`(^|/)node_modules/${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/`).test(input),
    ),
  );
}

async function readOptional(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * The ref of `adapter`'s stored build, or undefined when there is none. A
 * build counts only once its `pack.json` (written last) and `pack.js` exist.
 */
export async function storedPackRef(
  adapter: PackAdapter,
  storage: PackStorage,
): Promise<BuiltPackRef | undefined> {
  const key = storageKey(cacheKey(adapter));
  if (!(await storage.has(key, PACK_FILES.data))) return undefined;
  const code = await storage.read(key, PACK_FILES.code);
  if (code === undefined) return undefined;
  return packRef(adapter, code, await storage.read(key, PACK_FILES.css));
}

/**
 * Builds `adapter` into a stored pack, or returns the stored one
 * (`cached: true`). Throws `PackBuildError`; the work folder is removed either way.
 */
export async function buildPack(
  adapter: PackAdapter,
  deps: BuildPackDeps,
): Promise<{ ref: BuiltPackRef; cached: boolean }> {
  const problem = packAdapterProblem(adapter);
  if (problem !== undefined) throw new PackBuildError('INVALID_ADAPTER', problem);

  const stored = await storedPackRef(adapter, deps.storage);
  if (stored !== undefined) {
    deps.log(`${cacheKey(adapter)}: already built`);
    return { ref: stored, cached: true };
  }

  const key = storageKey(cacheKey(adapter));
  await mkdir(deps.workRoot, { recursive: true });
  const dir = await mkdtemp(path.join(deps.workRoot, `${key}-`));
  try {
    await writeWorkFiles(dir, adapter);
    deps.log(`${cacheKey(adapter)}: installing and bundling in ${BUILDER_IMAGE}`);
    const { exitCode, output } = await deps.runner
      .run({
        image: BUILDER_IMAGE,
        workdir: dir,
        command: BUILD_COMMAND,
        timeoutMs: BUILD_TIMEOUT_MS,
      })
      .catch((error: unknown) => {
        if (error instanceof PackBuildError) deps.log(error.log);
        throw error;
      });
    deps.log(output);
    if (exitCode !== 0) {
      const bundling = output.split('\n').some((line) => line.trim() === BUNDLE_START_MARKER);
      throw new PackBuildError(
        bundling ? 'BUNDLE_FAILED' : 'INSTALL_FAILED',
        `${bundling ? 'bundle' : 'npm install'} exited with code ${exitCode}`,
        output,
      );
    }

    const meta = await readOptional(path.join(dir, 'dist/meta.json'));
    const code = await readOptional(path.join(dir, 'dist', PACK_FILES.code));
    if (meta === undefined || code === undefined) {
      throw new PackBuildError(
        'OUTPUT_MISSING',
        'the build wrote no dist/pack.js or dist/meta.json',
        output,
      );
    }
    const inputs = Object.keys(
      (JSON.parse(meta.toString('utf8')) as { inputs?: object }).inputs ?? {},
    );
    const shared = bundledSharedInputs(inputs);
    if (shared.length > 0) {
      throw new PackBuildError(
        'SHARED_MODULE_BUNDLED',
        `the bundle contains shared module files: ${shared.slice(0, 5).join(', ')}`,
        output,
      );
    }
    const css = await readOptional(path.join(dir, 'dist', PACK_FILES.css));

    await deps.storage.write(key, PACK_FILES.code, code);
    if (css !== undefined) await deps.storage.write(key, PACK_FILES.css, css);
    // Last: a stored pack.json means the pack is complete.
    await deps.storage.write(
      key,
      PACK_FILES.data,
      Buffer.from(`${JSON.stringify(adapter.pack)}\n`, 'utf8'),
    );
    const ref = packRef(adapter, code, css);
    deps.log(`${cacheKey(adapter)}: stored, sha256 ${ref.sha256}`);
    return { ref, cached: false };
  } finally {
    // A folder that cannot be removed (e.g. files owned by the container's user)
    // is logged; it must not replace the build's own result or error.
    try {
      await rm(dir, { recursive: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      deps.log(`${cacheKey(adapter)}: could not remove work folder ${dir}: ${reason}`);
    }
  }
}

function packRef(
  adapter: PackAdapter,
  code: Uint8Array,
  css: Uint8Array | undefined,
): BuiltPackRef {
  const ref: BuiltPackRef = {
    version: adapter.pack.version,
    adapter: adapter.adapterVersion,
    sha256: sha256(code),
  };
  if (css !== undefined) ref.cssSha256 = sha256(css);
  return ref;
}
