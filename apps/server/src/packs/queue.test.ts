import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackRef } from '@linkly/ir';
import {
  DiskPackStorage,
  OUTPUT_LIMIT_BYTES,
  PackBuildError,
  type ContainerRunner,
} from '@linkly/pack-builder';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildState,
  enqueueAction,
  failureReason,
  jobOf,
  parseFailure,
  runPackBuild,
  statusFromJob,
  tailText,
  toPackRef,
  UnknownAdapterError,
} from './queue';

const REF = { version: '6.1.6', adapter: '0.1.0', sha256: 'b'.repeat(64) };

describe('enqueueAction', () => {
  it.each([
    ['waiting', 'reuse'],
    ['delayed', 'reuse'],
    ['active', 'reuse'],
    ['prioritized', 'reuse'],
    ['waiting-children', 'reuse'],
    ['completed', 'replace'],
    ['failed', 'replace'],
    ['unknown', 'replace'],
  ] as const)('an existing %s job → %s', (state, action) => {
    expect(enqueueAction(state)).toBe(action);
  });

  it('no job under the id → add', () => {
    expect(enqueueAction(undefined)).toBe('add');
  });
});

describe('statusFromJob', () => {
  it('a failed job with an `INSTALL_FAILED: …` reason → error.code INSTALL_FAILED, no ref', () => {
    expect(
      statusFromJob({
        state: 'failed',
        failedReason: 'INSTALL_FAILED: npm install exited with code 1',
        returnvalue: null,
        log: 'npm error 404',
      }),
    ).toEqual({
      state: 'failed',
      error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
      log: 'npm error 404',
    });
  });

  it('a failed job whose reason has no code → INTERNAL_ERROR', () => {
    expect(statusFromJob({ state: 'failed', failedReason: 'job stalled', log: '' })?.error).toEqual(
      { code: 'INTERNAL_ERROR', message: 'job stalled' },
    );
  });

  it('a completed job → succeeded with its ref and no error', () => {
    expect(statusFromJob({ state: 'completed', returnvalue: { ref: REF }, log: 'done' })).toEqual({
      state: 'succeeded',
      ref: REF,
      log: 'done',
    });
  });

  it.each([
    ['waiting', 'queued'],
    ['active', 'running'],
  ] as const)('a %s job → %s with neither ref nor error', (state, apiState) => {
    expect(statusFromJob({ state, log: '' })).toEqual({ state: apiState, log: '' });
  });

  it('a job BullMQ no longer knows → undefined', () => {
    expect(statusFromJob({ state: 'unknown', log: '' })).toBeUndefined();
  });

  it('keeps only the last 200 KB of the log', () => {
    const status = statusFromJob({ state: 'active', log: 'x'.repeat(OUTPUT_LIMIT_BYTES + 1) });
    expect(status?.log).toHaveLength(OUTPUT_LIMIT_BYTES);
  });
});

describe('failureReason', () => {
  it('a PackBuildError → `CODE: message`, which reads back as that code', () => {
    const reason = failureReason(new PackBuildError('BUNDLE_FAILED', 'bundle exited with code 1'));
    expect(reason).toBe('BUNDLE_FAILED: bundle exited with code 1');
    expect(parseFailure(reason)).toEqual({
      code: 'BUNDLE_FAILED',
      message: 'bundle exited with code 1',
    });
  });

  it('any other error → no build code: it reads back as INTERNAL_ERROR', () => {
    const reason = failureReason(new Error('EACCES: permission denied'));
    expect(reason).not.toMatch(/^EACCES/);
    expect(parseFailure(reason)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'EACCES: permission denied',
    });
    expect(parseFailure(failureReason('thrown string')).code).toBe('INTERNAL_ERROR');
  });
});

describe('buildState', () => {
  it('maps BullMQ states to queued, running, succeeded and failed', () => {
    expect(buildState('waiting')).toBe('queued');
    expect(buildState('delayed')).toBe('queued');
    expect(buildState('prioritized')).toBe('queued');
    expect(buildState('waiting-children')).toBe('queued');
    expect(buildState('active')).toBe('running');
    expect(buildState('completed')).toBe('succeeded');
    expect(buildState('failed')).toBe('failed');
  });

  it('reports a job that does not exist as undefined', () => {
    expect(buildState('unknown')).toBeUndefined();
  });
});

describe('parseFailure', () => {
  it('splits CODE: message', () => {
    expect(parseFailure('INSTALL_FAILED: npm install exited with code 1')).toEqual({
      code: 'INSTALL_FAILED',
      message: 'npm install exited with code 1',
    });
  });

  it('keeps a multi-line message whole', () => {
    expect(parseFailure('BUNDLE_FAILED: a\nb')).toEqual({ code: 'BUNDLE_FAILED', message: 'a\nb' });
  });

  it('reports a reason without a code, or none, as INTERNAL_ERROR', () => {
    expect(parseFailure('job stalled more than allowable limit')).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'job stalled more than allowable limit',
    });
    expect(parseFailure(undefined)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'unknown failure',
    });
  });
});

describe('tailText', () => {
  it('keeps text at the limit unchanged and cuts longer text to its last bytes', () => {
    expect(tailText('abcdef', 6)).toBe('abcdef');
    expect(tailText('abcdefgh', 6)).toBe('cdefgh');
    expect(tailText('', 6)).toBe('');
  });

  it('drops a character cut in half at the start', () => {
    // '가' is 3 bytes; keeping 4 bytes of '가나' cuts '가'.
    expect(tailText('가나', 4)).toBe('나');
  });

  it('defaults to the 200 KB output limit', () => {
    const text = 'x'.repeat(OUTPUT_LIMIT_BYTES + 10);
    expect(tailText(text)).toHaveLength(OUTPUT_LIMIT_BYTES);
  });
});

describe('jobOf', () => {
  it('reads a job queued before T4.4a ({ adapter } only) as an adapter job', () => {
    expect(jobOf({ adapter: 'mui' })).toEqual({ kind: 'adapter', adapter: 'mui' });
  });

  it('passes adapter and project jobs through unchanged', () => {
    const project = { kind: 'project' as const, draft: { components: [], files: {}, ranges: {} } };
    expect(jobOf(project)).toBe(project);
    expect(jobOf({ kind: 'adapter', adapter: 'mui' })).toEqual({ kind: 'adapter', adapter: 'mui' });
  });
});

describe('statusFromJob — dependencies', () => {
  it('a succeeded build carries its dependencies, keys sorted', () => {
    const status = statusFromJob({
      state: 'completed',
      returnvalue: { ref: REF, dependencies: { zod: '4.6.7', clsx: '2.1.1' } },
      log: '',
    });
    expect(status).toEqual({
      state: 'succeeded',
      ref: REF,
      dependencies: { clsx: '2.1.1', zod: '4.6.7' },
      log: '',
    });
    expect(Object.keys(status?.dependencies ?? {})).toEqual(['clsx', 'zod']);
  });

  it('a result stored before T4.4a ({ ref } only) has no dependencies field (boundary)', () => {
    expect(statusFromJob({ state: 'completed', returnvalue: { ref: REF }, log: '' })).toEqual({
      state: 'succeeded',
      ref: REF,
      log: '',
    });
  });

  it('a failed or running job never carries dependencies', () => {
    expect(
      statusFromJob({
        state: 'failed',
        failedReason: 'RESOLVE_FAILED: npm could not resolve clsx',
        log: '',
      }),
    ).toEqual({
      state: 'failed',
      error: { code: 'RESOLVE_FAILED', message: 'npm could not resolve clsx' },
      log: '',
    });
    expect(statusFromJob({ state: 'active', log: '' })?.dependencies).toBeUndefined();
  });
});

describe('runPackBuild', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const TMP = path.join(
    repoRoot,
    '.claude/tmp/pack-builder-test',
    `queue-${process.pid}-${randomUUID().slice(0, 8)}`,
  );
  afterEach(async () => {
    await rm(TMP, { recursive: true, force: true });
  });

  /** Writes a lock for `npm install --package-lock-only` runs and dist/ for builds. */
  const runs: string[][] = [];
  const runner: ContainerRunner = {
    async run(options) {
      runs.push([...options.command]);
      if (options.command[0] === 'npm') {
        const lock = { packages: { 'node_modules/clsx': { version: '2.1.1' } } };
        await writeFile(path.join(options.workdir, 'package-lock.json'), JSON.stringify(lock));
        return { exitCode: 0, output: 'resolved\n' };
      }
      await mkdir(path.join(options.workdir, 'dist'), { recursive: true });
      await writeFile(
        path.join(options.workdir, 'dist/pack.js'),
        'export const linklyExports = {};',
      );
      await writeFile(path.join(options.workdir, 'dist/meta.json'), '{"inputs":{}}');
      return { exitCode: 0, output: 'built\n' };
    },
  };
  const options = () => ({
    adapters: new Map(),
    storage: new DiskPackStorage(path.join(TMP, 'packs')),
    runner,
    workRoot: path.join(TMP, 'work'),
    log: () => {},
  });
  const draft = {
    components: [
      {
        component: null,
        manifest: {
          name: 'Badge',
          category: 'acme',
          importPath: '@/vendor/acme/Badge',
          props: {},
          style: { target: 'wrapper' as const },
          defaultSize: { width: 'hug' as const, height: 'hug' as const },
          canHaveChildren: false,
        },
      },
    ],
    files: { 'src/vendor/acme/Badge.tsx': 'export const Badge = () => null;\n' },
    ranges: { clsx: '^2.1.0' },
  };

  it('a project job: resolves the ranges, builds, returns the hashed version and exact dependencies', async () => {
    runs.length = 0;
    const result = await runPackBuild({ kind: 'project', draft }, options());
    expect(runs.map((command) => command[0])).toEqual(['npm', 'sh']);
    expect(result.dependencies).toEqual({ clsx: '2.1.1' });
    expect(result.ref.version).toMatch(/^1\.0\.0-r[0-9a-f]{12}$/);
    expect(result.ref.adapter).toBe('0.1.0');
  });

  it('an adapter job returns the adapter pack’s dependencies, sorted', async () => {
    const adapter = {
      id: 'demo',
      adapterVersion: '0.1.0',
      install: { '@demo/ui': '1.2.3' },
      pack: {
        id: 'demo',
        version: '1.2.3',
        dependencies: { zod: '4.6.7', '@demo/ui': '1.2.3' },
        components: draft.components,
      },
    };
    const result = await runPackBuild(
      { kind: 'adapter', adapter: 'demo' },
      { ...options(), adapters: new Map([['demo', adapter]]) },
    );
    expect(result.dependencies).toEqual({ '@demo/ui': '1.2.3', zod: '4.6.7' });
    expect(Object.keys(result.dependencies ?? {})).toEqual(['@demo/ui', 'zod']);
  });

  it('an unknown adapter id → UnknownAdapterError (error)', async () => {
    await expect(runPackBuild({ kind: 'adapter', adapter: 'nope' }, options())).rejects.toThrow(
      new UnknownAdapterError('nope'),
    );
  });
});

describe('toPackRef', () => {
  it('passes the builder ref through as an IR PackRef', () => {
    const ref: PackRef = toPackRef({ version: '1.0.0', adapter: '0.1.0', sha256: 'a'.repeat(64) });
    expect(ref).toEqual({ version: '1.0.0', adapter: '0.1.0', sha256: 'a'.repeat(64) });
  });
});
