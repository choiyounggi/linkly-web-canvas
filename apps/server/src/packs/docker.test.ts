// Real Docker + Redis: builds a small real library in a container through the
// HTTP routes and the BullMQ worker. Runs only with LINKLY_DOCKER_TESTS=1.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  bundledSharedInputs,
  DiskPackStorage,
  DockerRunner,
  type ContainerRunner,
} from '@linkly/pack-builder';
import {
  PACK_EXPORTS,
  PACK_FILES,
  packFilePath,
  SHARED_GLOBAL,
  type PackAdapter,
} from '@linkly/registry';
import type { Worker } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { BullPackBuildQueue, startPackBuildWorker, type PackBuildStatus } from './queue';

const ENABLED = process.env['LINKLY_DOCKER_TESTS'] === '1';
const REASON = 'needs Docker and network: set LINKLY_DOCKER_TESTS=1';
const run = promisify(execFile);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const TMP = path.join(
  repoRoot,
  '.claude/tmp/pack-builder-test',
  `${process.pid}-${randomUUID().slice(0, 8)}`,
);
const REDIS_NAME = `linkly-pack-test-redis-${randomUUID().slice(0, 8)}`;
const BUILD_WAIT_MS = 5 * 60 * 1000;

const library = (id: string, version: string): PackAdapter => ({
  id,
  adapterVersion: '0.1.0',
  install: { 'react-error-boundary': version },
  pack: {
    id,
    version,
    dependencies: { 'react-error-boundary': version },
    components: [
      {
        component: null,
        manifest: {
          name: 'ErrorBoundary',
          category: 'test',
          importPath: 'react-error-boundary',
          props: {},
          style: { target: 'wrapper' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: true,
        },
      },
    ],
  },
});
const GOOD = library('react-error-boundary', '6.1.6');
const MISSING = library('linkly-test-missing-version', '999.0.0');

const portIsFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

async function freePort(): Promise<number> {
  for (let port = 6390; port <= 6399; port++) {
    if (await portIsFree(port)) return port;
  }
  throw new Error('no free port in 6390-6399 for the test Redis');
}

async function waitForRedis(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const { stdout } = await run('docker', ['exec', REDIS_NAME, 'redis-cli', 'ping']).catch(() => ({
      stdout: '',
    }));
    if (stdout.trim() === 'PONG') return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('test Redis did not answer PING');
}

describe('pack builds with real Docker and Redis', () => {
  let app: FastifyInstance;
  let worker: Worker;
  let redisStarted = false;
  /** esbuild metafile inputs of each finished container run. */
  const metaInputs: string[][] = [];

  beforeAll(async () => {
    if (!ENABLED) return;
    const port = await freePort();
    await run('docker', [
      'run',
      '-d',
      '--rm',
      '--name',
      REDIS_NAME,
      '-p',
      `127.0.0.1:${port}:6379`,
      'redis:7',
    ]);
    redisStarted = true;
    await waitForRedis();
    const url = `redis://127.0.0.1:${port}`;
    const docker = new DockerRunner();
    // Reads the metafile before buildPack removes the work folder.
    const runner: ContainerRunner = {
      async run(options) {
        const result = await docker.run(options);
        const meta = await readFile(path.join(options.workdir, 'dist/meta.json'), 'utf8').catch(
          () => undefined,
        );
        if (meta !== undefined) {
          metaInputs.push(Object.keys((JSON.parse(meta) as { inputs: object }).inputs));
        }
        return result;
      },
    };
    const adapters = new Map([
      [GOOD.id, GOOD],
      [MISSING.id, MISSING],
    ]);
    const storage = new DiskPackStorage(path.join(TMP, 'packs'));
    worker = startPackBuildWorker({
      redis: { url },
      adapters,
      storage,
      runner,
      workRoot: path.join(TMP, 'work'),
    });
    app = buildApp({
      packAdapters: adapters,
      packStorage: storage,
      packQueue: new BullPackBuildQueue({ url }),
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await worker?.close();
    // Only the container this file started.
    if (redisStarted) await run('docker', ['stop', REDIS_NAME]);
    await rm(TMP, { recursive: true, force: true });
  }, 60_000);

  const postBuild = (adapter: string) =>
    app.inject({ method: 'POST', url: '/packs/builds', payload: { adapter } });

  async function waitForBuild(jobId: string): Promise<PackBuildStatus> {
    const until = Date.now() + BUILD_WAIT_MS;
    while (Date.now() < until) {
      const res = await app.inject({
        method: 'GET',
        url: `/packs/builds/${encodeURIComponent(jobId)}`,
      });
      const status = res.json<PackBuildStatus>();
      if (status.state === 'succeeded' || status.state === 'failed') return status;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`build ${jobId} did not finish in ${BUILD_WAIT_MS} ms`);
  }

  it.skipIf(!ENABLED)(
    `builds ${GOOD.id}@${GOOD.pack.version} without React inside, usable with a shared React (${REASON})`,
    async () => {
      const queued = await postBuild(GOOD.id);
      expect(queued.statusCode).toBe(202);
      const { jobId } = queued.json<{ jobId: string }>();
      const status = await waitForBuild(jobId);
      expect(status.error).toBeUndefined();
      expect(status.state).toBe('succeeded');
      expect(status.ref?.sha256).toMatch(/^[0-9a-f]{64}$/);

      // The plan's (정): no react in the metafile inputs; react came from the shared global.
      expect(metaInputs).toHaveLength(1);
      const inputs = metaInputs[0]!;
      expect(inputs.some((input) => input.startsWith('node_modules/react-error-boundary/'))).toBe(
        true,
      );
      expect(bundledSharedInputs(inputs)).toEqual([]);
      expect(inputs.filter((input) => /node_modules\/react\//.test(input))).toEqual([]);
      expect(inputs).toContain('linkly-shared:react');

      const code = await app.inject({
        method: 'GET',
        url: packFilePath(GOOD.id, GOOD.pack.version, GOOD.adapterVersion, PACK_FILES.code),
      });
      expect(code.statusCode).toBe(200);
      const file = path.join(TMP, 'imported-pack.mjs');
      await mkdir(TMP, { recursive: true });
      await writeFile(file, code.rawPayload);
      const shared = globalThis as Record<string, unknown>;
      shared[SHARED_GLOBAL] = {
        react: await import('react'),
        'react/jsx-runtime': await import('react/jsx-runtime'),
        'react/jsx-dev-runtime': await import('react/jsx-dev-runtime'),
      };
      try {
        const pack = (await import(pathToFileURL(file).href)) as Record<
          string,
          Record<string, unknown>
        >;
        expect(Object.keys(pack[PACK_EXPORTS]!)).toEqual(['react-error-boundary#ErrorBoundary']);
        expect(typeof pack[PACK_EXPORTS]!['react-error-boundary#ErrorBoundary']).toBe('function');
      } finally {
        delete shared[SHARED_GLOBAL];
      }
    },
    BUILD_WAIT_MS + 30_000,
  );

  it.skipIf(!ENABLED)(
    `answers a second request for the same key from the cache (${REASON})`,
    async () => {
      const res = await postBuild(GOOD.id);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ state: 'succeeded', cached: true });
      expect(metaInputs).toHaveLength(1);
    },
  );

  it.skipIf(!ENABLED)(
    `fails a build whose version does not exist, keeping the npm log (${REASON})`,
    async () => {
      const queued = await postBuild(MISSING.id);
      expect(queued.statusCode).toBe(202);
      const status = await waitForBuild(queued.json<{ jobId: string }>().jobId);
      expect(status.state).toBe('failed');
      expect(status.error?.code).toBe('INSTALL_FAILED');
      expect(status.log).toMatch(/npm error/);
      expect(status.log).toContain('999.0.0');
    },
    BUILD_WAIT_MS + 30_000,
  );
});
