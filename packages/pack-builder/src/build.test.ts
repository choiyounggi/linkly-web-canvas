import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PACK_FILES, type PackFile } from '@linkly/registry';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPack, bundledSharedInputs } from './build';
import { BUILD_COMMAND, BUILD_TIMEOUT_MS, BUILDER_IMAGE, BUNDLE_START_MARKER } from './constants';
import { PackBuildError } from './errors';
import type { ContainerRunner, ContainerRunOptions } from './runner';
import { DiskPackStorage, type PackStorage } from './storage';
import { scratchRoot, testAdapter } from './test-helpers';
import { cacheKey, storageKey } from './workdir';

const scratch = scratchRoot();
/** Folders a test made read-only; made writable again before cleanup. */
const locked: string[] = [];
afterEach(async () => {
  for (const dir of locked.splice(0)) await chmod(dir, 0o755);
  await scratch.cleanup();
});
/** Root ignores folder permissions, so a read-only folder cannot make `rm` fail. */
const IS_ROOT = process.getuid?.() === 0;

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const INSTALLED = 'added 3 packages in 2s\n';

interface FakeBuild {
  exitCode?: number;
  output?: string;
  /** dist/ files the fake container writes. */
  dist?: Record<string, string>;
  inputs?: string[];
}

/** A runner that records each run's work folder files and writes dist/ like build.mjs would. */
function fakeRunner(build: FakeBuild = {}) {
  const runs: { options: ContainerRunOptions; files: string[] }[] = [];
  const runner: ContainerRunner = {
    async run(options) {
      runs.push({ options, files: (await readdir(options.workdir)).sort() });
      const dist = build.dist ?? { 'pack.js': 'export const linklyExports={};' };
      await mkdir(path.join(options.workdir, 'dist'), { recursive: true });
      for (const [file, text] of Object.entries(dist)) {
        await writeFile(path.join(options.workdir, 'dist', file), text);
      }
      const inputs = Object.fromEntries(
        (build.inputs ?? ['entry.js', 'linkly-shared:react']).map((i) => [i, { bytes: 1 }]),
      );
      await writeFile(path.join(options.workdir, 'dist/meta.json'), JSON.stringify({ inputs }));
      return {
        exitCode: build.exitCode ?? 0,
        output: build.output ?? `${INSTALLED}${BUNDLE_START_MARKER}\n`,
      };
    },
  };
  return { runner, runs };
}

/** Storage that records the order of writes. */
class RecordingStorage implements PackStorage {
  readonly writes: string[] = [];
  constructor(private readonly inner: PackStorage) {}
  has(key: string, file: PackFile) {
    return this.inner.has(key, file);
  }
  read(key: string, file: PackFile) {
    return this.inner.read(key, file);
  }
  async write(key: string, file: PackFile, bytes: Uint8Array) {
    this.writes.push(file);
    await this.inner.write(key, file, bytes);
  }
}

async function setup(build: FakeBuild = {}) {
  const root = await scratch.make();
  const storage = new RecordingStorage(new DiskPackStorage(path.join(root, 'packs')));
  const workRoot = path.join(root, 'work');
  const { runner, runs } = fakeRunner(build);
  const log: string[] = [];
  const deps = { runner, storage, workRoot, log: (line: string) => log.push(line) };
  return { deps, storage, runs, log, workRoot };
}

describe('buildPack — success', () => {
  it('stores pack.js, pack.css and pack.json (last) and returns their hashes', async () => {
    const css = '.x{color:red}';
    const code = 'export const linklyExports={a:1};';
    const { deps, storage, runs, workRoot } = await setup({
      dist: { 'pack.js': code, 'pack.css': css },
    });
    const adapter = testAdapter();
    const result = await buildPack(adapter, deps);
    expect(result).toEqual({
      cached: false,
      ref: { version: '1.2.3', adapter: '0.1.0', sha256: sha(code), cssSha256: sha(css) },
    });
    expect(result.ref.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(storage.writes).toEqual(['pack.js', 'pack.css', 'pack.json']);
    const key = storageKey(cacheKey(adapter));
    expect(JSON.parse((await storage.read(key, PACK_FILES.data))!.toString())).toEqual(
      adapter.pack,
    );
    // The container saw the four build files and ran the fixed command.
    expect(runs).toHaveLength(1);
    expect(runs[0]!.files).toEqual(['.npmrc', 'build.mjs', 'entry.js', 'package.json']);
    expect(runs[0]!.options).toMatchObject({
      image: BUILDER_IMAGE,
      command: BUILD_COMMAND,
      timeoutMs: BUILD_TIMEOUT_MS,
    });
    expect(path.dirname(runs[0]!.options.workdir)).toBe(workRoot);
    expect(path.basename(runs[0]!.options.workdir).startsWith(`${key}-`)).toBe(true);
    // The work folder is gone.
    expect(await readdir(workRoot)).toEqual([]);
  });

  it('stores two files and no cssSha256 when the pack has no CSS', async () => {
    const { deps, storage } = await setup();
    const { ref } = await buildPack(testAdapter(), deps);
    expect(ref).not.toHaveProperty('cssSha256');
    expect(storage.writes).toEqual(['pack.js', 'pack.json']);
  });

  it('uses the stored pack without running a container when pack.json exists', async () => {
    const { deps, runs, storage } = await setup();
    const first = await buildPack(testAdapter(), deps);
    const second = await buildPack(testAdapter(), deps);
    expect(runs).toHaveLength(1);
    expect(second).toEqual({ ref: first.ref, cached: true });
    expect(storage.writes).toHaveLength(2);
  });

  it('builds again when only pack.js is stored (an unfinished earlier build)', async () => {
    const { deps, runs, storage } = await setup();
    await storage.write(storageKey(cacheKey(testAdapter())), PACK_FILES.code, Buffer.from('old'));
    const result = await buildPack(testAdapter(), deps);
    expect(result.cached).toBe(false);
    expect(runs).toHaveLength(1);
  });
});

describe('buildPack — failures', () => {
  it('fails INSTALL_FAILED with the npm log kept and the work folder removed', async () => {
    const output = 'npm error code ETARGET\nnpm error notarget No matching version\n';
    const { deps, log, workRoot, storage } = await setup({ exitCode: 1, output });
    const error = await buildPack(testAdapter(), deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PackBuildError);
    expect(error).toMatchObject({ code: 'INSTALL_FAILED', log: output });
    expect(log).toContain(output);
    expect(await readdir(workRoot)).toEqual([]);
    expect(storage.writes).toEqual([]);
  });

  it('fails BUNDLE_FAILED when the build script had started', async () => {
    const output = `${INSTALLED}${BUNDLE_START_MARKER}\n✘ [ERROR] Could not resolve "x"\n`;
    const { deps, workRoot } = await setup({ exitCode: 1, output });
    await expect(buildPack(testAdapter(), deps)).rejects.toMatchObject({
      code: 'BUNDLE_FAILED',
      log: output,
    });
    expect(await readdir(workRoot)).toEqual([]);
  });

  it('fails SHARED_MODULE_BUNDLED when react files are bundle inputs', async () => {
    const { deps, storage } = await setup({
      inputs: ['entry.js', 'node_modules/react/index.js', 'node_modules/react/cjs/react.js'],
    });
    await expect(buildPack(testAdapter(), deps)).rejects.toMatchObject({
      code: 'SHARED_MODULE_BUNDLED',
    });
    expect(storage.writes).toEqual([]);
  });

  it('fails OUTPUT_MISSING when the build wrote no pack.js', async () => {
    const { deps } = await setup({ dist: {} });
    await expect(buildPack(testAdapter(), deps)).rejects.toMatchObject({ code: 'OUTPUT_MISSING' });
  });

  it('fails INVALID_ADAPTER before touching storage or the runner', async () => {
    const { deps, runs } = await setup();
    const bad = testAdapter({ install: { react: '19.3.1' } });
    await expect(buildPack(bad, deps)).rejects.toMatchObject({ code: 'INVALID_ADAPTER' });
    expect(runs).toHaveLength(0);
  });

  it('removes the work folder when the runner itself throws, and logs its output', async () => {
    const { deps, workRoot, log } = await setup();
    deps.runner = {
      run: () => Promise.reject(new PackBuildError('BUILD_TIMEOUT', 'killed', 'partial output')),
    };
    await expect(buildPack(testAdapter(), deps)).rejects.toMatchObject({ code: 'BUILD_TIMEOUT' });
    expect(log).toContain('partial output');
    expect(await readdir(workRoot)).toEqual([]);
  });
});

describe('buildPack — a work folder that cannot be removed', () => {
  /** Wraps the runner so the container leaves a read-only folder holding a file, like files owned by another uid. */
  function leaveLockedFolder(runner: ContainerRunner): ContainerRunner {
    return {
      async run(options) {
        const result = await runner.run(options);
        const dir = path.join(options.workdir, 'node_modules/owned-by-container');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'index.js'), '');
        await chmod(dir, 0o555);
        locked.push(dir);
        return result;
      },
    };
  }

  it.skipIf(IS_ROOT)('still returns the built ref and logs the cleanup failure', async () => {
    const { deps, log, storage } = await setup();
    deps.runner = leaveLockedFolder(deps.runner);
    const result = await buildPack(testAdapter(), deps);
    expect(result.cached).toBe(false);
    expect(result.ref.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(storage.writes).toEqual(['pack.js', 'pack.json']);
    expect(log.some((line) => line.includes('could not remove work folder'))).toBe(true);
  });

  it.skipIf(IS_ROOT)('keeps the original build error, not the cleanup error', async () => {
    const { deps, log } = await setup({ exitCode: 1, output: 'npm error code E404\n' });
    deps.runner = leaveLockedFolder(deps.runner);
    await expect(buildPack(testAdapter(), deps)).rejects.toMatchObject({ code: 'INSTALL_FAILED' });
    expect(log.some((line) => line.includes('could not remove work folder'))).toBe(true);
  });
});

describe('bundledSharedInputs', () => {
  it('finds react, react-dom and scheduler files at any node_modules depth', () => {
    expect(
      bundledSharedInputs([
        'entry.js',
        'linkly-shared:react',
        'node_modules/react/index.js',
        'node_modules/react-dom/client.js',
        'node_modules/scheduler/index.js',
        'node_modules/lib/node_modules/react/jsx-runtime.js',
        'node_modules/react-is/index.js',
        'node_modules/react-error-boundary/dist/index.js',
      ]),
    ).toEqual([
      'node_modules/react/index.js',
      'node_modules/react-dom/client.js',
      'node_modules/scheduler/index.js',
      'node_modules/lib/node_modules/react/jsx-runtime.js',
    ]);
  });

  it('finds nothing in an empty input list', () => {
    expect(bundledSharedInputs([])).toEqual([]);
  });

  it('reads a stored pack.json as the adapter pack data', async () => {
    const { deps } = await setup();
    await buildPack(testAdapter(), deps);
    const file = path.join(scratch.dir, 'packs', storageKey(cacheKey(testAdapter())), 'pack.json');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(testAdapter().pack);
  });
});
