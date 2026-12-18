import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILDER_IMAGE, RESOLVE_COMMAND, RESOLVE_TIMEOUT_MS } from './constants';
import { PackBuildError } from './errors';
import { resolveVersions } from './resolve';
import type { ContainerRunner, ContainerRunOptions } from './runner';
import { scratchRoot } from './test-helpers';
import { NPMRC_SOURCE } from './workdir';

const scratch = scratchRoot();
afterEach(async () => {
  await scratch.cleanup();
});

interface FakeResolve {
  exitCode?: number;
  output?: string;
  /** package-lock.json the fake container writes; none when undefined. */
  lock?: unknown;
  /** The run rejects with this instead. */
  reject?: Error;
}

/** A runner that records each run's package.json and writes package-lock.json like npm would. */
function fakeRunner(fake: FakeResolve = {}) {
  const runs: { options: ContainerRunOptions; pkg: unknown; npmrc: string }[] = [];
  const runner: ContainerRunner = {
    async run(options) {
      runs.push({
        options,
        pkg: JSON.parse(await readFile(path.join(options.workdir, 'package.json'), 'utf8')),
        npmrc: await readFile(path.join(options.workdir, '.npmrc'), 'utf8'),
      });
      if (fake.reject !== undefined) throw fake.reject;
      if (fake.lock !== undefined) {
        await writeFile(path.join(options.workdir, 'package-lock.json'), JSON.stringify(fake.lock));
      }
      return { exitCode: fake.exitCode ?? 0, output: fake.output ?? 'up to date\n' };
    },
  };
  return { runner, runs };
}

const lockOf = (versions: Record<string, string>) => ({
  lockfileVersion: 3,
  packages: Object.fromEntries(
    Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }]),
  ),
});

async function deps(runner: ContainerRunner) {
  const lines: string[] = [];
  return {
    deps: { runner, workRoot: await scratch.make(), log: (l: string) => lines.push(l) },
    lines,
  };
}

/** The PackBuildError `promise` rejects with. */
async function buildError(promise: Promise<unknown>): Promise<PackBuildError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PackBuildError);
  return error as PackBuildError;
}

describe('resolveVersions', () => {
  it('reads each range’s exact version from package-lock.json, keeps exact ones, sorts the keys', async () => {
    const { runner, runs } = fakeRunner({ lock: lockOf({ clsx: '2.1.1', '@scope/ui': '3.0.0' }) });
    const { deps: d, lines } = await deps(runner);
    const out = await resolveVersions({ clsx: '^2.1.0', zod: '4.6.7', '@scope/ui': '~3.0.0' }, d);
    expect(out).toEqual({ '@scope/ui': '3.0.0', clsx: '2.1.1', zod: '4.6.7' });
    expect(Object.keys(out)).toEqual(['@scope/ui', 'clsx', 'zod']);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options).toMatchObject({
      image: BUILDER_IMAGE,
      command: RESOLVE_COMMAND,
      timeoutMs: RESOLVE_TIMEOUT_MS,
    });
    expect(RESOLVE_TIMEOUT_MS).toBe(120_000);
    expect(RESOLVE_COMMAND).toContain('--package-lock-only');
    expect(RESOLVE_COMMAND).toContain('--ignore-scripts');
    // Only the ranges go to npm; the exact version does not.
    expect(runs[0]!.pkg).toMatchObject({ dependencies: { '@scope/ui': '~3.0.0', clsx: '^2.1.0' } });
    expect(runs[0]!.npmrc).toBe(NPMRC_SOURCE);
    expect(lines.join('\n')).toContain('resolved @scope/ui@3.0.0, clsx@2.1.1, zod@4.6.7');
    // The work folder is gone.
    expect(await readdir(scratch.dir)).toEqual([]);
  });

  it('starts no container when every version is already exact, or there is none (boundary)', async () => {
    const { runner, runs } = fakeRunner();
    const { deps: d } = await deps(runner);
    expect(await resolveVersions({ react: '19.3.1', clsx: '2.1.1' }, d)).toEqual({
      clsx: '2.1.1',
      react: '19.3.1',
    });
    expect(await resolveVersions({}, d)).toEqual({});
    expect(runs).toEqual([]);
  });

  it.each([
    ['file:', 'file:../x'],
    ['link:', 'link:../x'],
    ['workspace:', 'workspace:*'],
    ['git', 'git+https://example.invalid/x.git'],
    ['a GitHub shorthand', 'user/repo'],
    ['https:', 'https://example.invalid/x.tgz'],
    ['npm: alias', 'npm:other@1.0.0'],
    ['an empty range', ''],
  ])('refuses %s without starting a container (error)', async (_label, range) => {
    const { runner, runs } = fakeRunner();
    const { deps: d } = await deps(runner);
    const error = await buildError(resolveVersions({ clsx: '^2.1.0', evil: range }, d));
    expect(error.code).toBe('RESOLVE_FAILED');
    expect(error.message).toContain('evil');
    expect(runs).toEqual([]);
  });

  it('refuses a name that is not an npm package name', async () => {
    const { runner, runs } = fakeRunner();
    const { deps: d } = await deps(runner);
    const error = await buildError(resolveVersions({ 'Not A Name': '1.0.0' }, d));
    expect(error.code).toBe('RESOLVE_FAILED');
    expect(runs).toEqual([]);
  });

  it('a failing npm → RESOLVE_FAILED naming the packages, with its output, work folder removed', async () => {
    const { runner } = fakeRunner({ exitCode: 1, output: 'npm error 404 no-such-pkg' });
    const { deps: d } = await deps(runner);
    const error = await buildError(resolveVersions({ 'no-such-pkg': '^1.0.0' }, d));
    expect(error.code).toBe('RESOLVE_FAILED');
    expect(error.message).toContain('no-such-pkg');
    expect(error.log).toContain('npm error 404');
    expect(await readdir(scratch.dir)).toEqual([]);
  });

  it('a runner failure (timeout, docker missing) → RESOLVE_FAILED', async () => {
    const { runner } = fakeRunner({
      reject: new PackBuildError('BUILD_TIMEOUT', 'ran over', 'partial output'),
    });
    const { deps: d } = await deps(runner);
    const error = await buildError(resolveVersions({ clsx: '^2.1.0' }, d));
    expect(error.code).toBe('RESOLVE_FAILED');
    expect(error.message).toContain('clsx');
    expect(error.log).toBe('partial output');
    expect(await readdir(scratch.dir)).toEqual([]);
  });

  it('a lock without the package, or without a lock → RESOLVE_FAILED', async () => {
    const missing = fakeRunner({ lock: lockOf({ other: '1.0.0' }) });
    const first = await deps(missing.runner);
    expect((await buildError(resolveVersions({ clsx: '^2.1.0' }, first.deps))).message).toContain(
      'no exact version for clsx',
    );
    const none = fakeRunner();
    const second = await deps(none.runner);
    expect((await buildError(resolveVersions({ clsx: '^2.1.0' }, second.deps))).message).toContain(
      'no readable package-lock.json',
    );
  });
});
