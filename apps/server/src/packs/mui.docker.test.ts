// Real Docker + Redis: builds the real MUI adapter (PACK_ADAPTERS) through the
// HTTP routes and the BullMQ worker, then runs the bundle in Node with a shared
// React and through the canvas runtime's pack loader. Runs only with
// LINKLY_DOCKER_TESTS=1 (same Redis and cleanup as docker.test.ts).

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { PackRef } from '@linkly/ir';
import {
  bundledSharedInputs,
  DiskPackStorage,
  DockerRunner,
  type ContainerRunner,
} from '@linkly/pack-builder';
import { MUI_COMPONENT_NAMES, muiAdapter } from '@linkly/pack-mui';
import {
  createRegistry,
  exportKey,
  PACK_EXPORTS,
  PACK_FILES,
  packFilePath,
  SHARED_GLOBAL,
  type PackFile,
  type Registry,
} from '@linkly/registry';
import type { Worker } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JsxDevRuntime from 'react/jsx-dev-runtime';
import * as JsxRuntime from 'react/jsx-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { PACK_ADAPTERS } from './adapters';
import { BullPackBuildQueue, startPackBuildWorker, type PackBuildStatus } from './queue';

const ENABLED = process.env['LINKLY_DOCKER_TESTS'] === '1';
const REASON = 'needs Docker and network: set LINKLY_DOCKER_TESTS=1';
const run = promisify(execFile);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const TMP = path.join(
  repoRoot,
  '.claude/tmp/pack-builder-test',
  `mui-${process.pid}-${randomUUID().slice(0, 8)}`,
);
const REDIS_NAME = `linkly-pack-test-redis-${randomUUID().slice(0, 8)}`;
const BUILD_WAIT_MS = 10 * 60 * 1000;

const SHARED = {
  react: React,
  'react/jsx-runtime': JsxRuntime,
  'react/jsx-dev-runtime': JsxDevRuntime,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
};

/**
 * The part of `@linkly/canvas-runtime` this file uses. Imported through a
 * variable so the server's typecheck (no DOM lib) does not read the runtime's
 * DOM code; the runtime's own typecheck covers these signatures.
 */
interface CanvasRuntimePart {
  createPackLoader(options: {
    registry: Registry;
    document: Document;
    importCode: (code: string) => Promise<unknown>;
    shareModules: () => void;
  }): {
    load(
      packs: { id: string; ref: PackRef; code: string; css?: string; data: unknown }[],
    ): Promise<{ loaded: string[]; failed: unknown[] }>;
  };
  buildPalette(registry: Registry): { pack: string; name: string }[];
}
const CANVAS_RUNTIME = '@linkly/canvas-runtime';
const canvasRuntime = () => import(/* @vite-ignore */ CANVAS_RUNTIME) as Promise<CanvasRuntimePart>;

/** Every key linklyExports must hold: the ten components, the Provider and the theme factory. */
const EXPECTED_KEYS = [
  ...muiAdapter.pack.components.map(({ manifest }) =>
    exportKey(manifest.importPath, manifest.exportName ?? manifest.name),
  ),
  exportKey('@mui/material/styles', 'ThemeProvider'),
  exportKey('@mui/material/styles', 'createTheme'),
];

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

/** Runs `body` with the shared React in place, then takes it away again. */
async function withSharedReact<T>(body: () => Promise<T>): Promise<T> {
  const holder = globalThis as Record<string, unknown>;
  holder[SHARED_GLOBAL] = SHARED;
  try {
    return await body();
  } finally {
    delete holder[SHARED_GLOBAL];
  }
}

describe('the real MUI pack, built with Docker and Redis', () => {
  let app: FastifyInstance;
  let worker: Worker;
  let redisStarted = false;
  /** esbuild metafile inputs of each finished container run. */
  const metaInputs: string[][] = [];
  let ref: PackRef | undefined;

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
    const storage = new DiskPackStorage(path.join(TMP, 'packs'));
    worker = startPackBuildWorker({
      redis: { url },
      adapters: PACK_ADAPTERS,
      storage,
      runner,
      workRoot: path.join(TMP, 'work'),
    });
    app = buildApp({
      packAdapters: PACK_ADAPTERS,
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

  async function packFile(file: PackFile): Promise<{ status: number; body: string }> {
    const res = await app.inject({
      method: 'GET',
      url: packFilePath('mui', muiAdapter.pack.version, muiAdapter.adapterVersion, file),
    });
    return { status: res.statusCode, body: res.body };
  }

  it.skipIf(!ENABLED)(
    `builds mui@${muiAdapter.pack.version} without React, react-dom or scheduler inside (${REASON})`,
    async () => {
      const started = Date.now();
      const queued = await app.inject({
        method: 'POST',
        url: '/packs/builds',
        payload: { adapter: 'mui' },
      });
      expect(queued.statusCode).toBe(202);
      const status = await waitForBuild(queued.json<{ jobId: string }>().jobId);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      expect(status.error).toBeUndefined();
      expect(status.state).toBe('succeeded');
      ref = status.ref;
      expect(ref?.sha256).toMatch(/^[0-9a-f]{64}$/);

      expect(metaInputs).toHaveLength(1);
      const inputs = metaInputs[0]!;
      expect(inputs.some((input) => input.startsWith('node_modules/@mui/material/'))).toBe(true);
      expect(bundledSharedInputs(inputs)).toEqual([]);
      expect(
        inputs.filter((input) => /node_modules\/(react|react-dom|scheduler)\//.test(input)),
      ).toEqual([]);

      const code = await packFile(PACK_FILES.code);
      expect(code.status).toBe(200);
      console.log(
        `[mui.docker] build ${seconds} s, pack.js ${Buffer.byteLength(code.body)} bytes, css ${ref?.cssSha256 === undefined ? 'none' : 'yes'}`,
      );
    },
    BUILD_WAIT_MS + 30_000,
  );

  it.skipIf(!ENABLED)(
    `pack.js run in Node with a shared React exports all ten components, ThemeProvider and createTheme (${REASON})`,
    async () => {
      expect(ref).toBeDefined();
      const code = await packFile(PACK_FILES.code);
      const file = path.join(TMP, 'imported-mui-pack.mjs');
      await mkdir(TMP, { recursive: true });
      await writeFile(file, code.body);
      const table = await withSharedReact(async () => {
        const pack = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
        return pack[PACK_EXPORTS] as Record<string, unknown>;
      });
      expect(EXPECTED_KEYS).toHaveLength(12);
      for (const key of EXPECTED_KEYS) {
        expect(Object.hasOwn(table, key), key).toBe(true);
        expect(table[key], key).toBeTruthy();
      }
      expect(typeof table[exportKey('@mui/material/styles', 'createTheme')]).toBe('function');
    },
    60_000,
  );

  it.skipIf(!ENABLED)(
    `the canvas runtime's pack loader takes pack.js, pack.json and the ref: no failures, ten mui/ palette entries (${REASON})`,
    async () => {
      expect(ref).toBeDefined();
      const code = await packFile(PACK_FILES.code);
      const data = await packFile(PACK_FILES.data);
      expect(data.status).toBe(200);
      const css = ref!.cssSha256 === undefined ? undefined : (await packFile(PACK_FILES.css)).body;
      const { buildPalette, createPackLoader } = await canvasRuntime();
      const registry = createRegistry();
      const styles: unknown[] = [];
      // Only the head's style element is used (pack.css), and only when there is CSS.
      const document = {
        createElement: () => ({ dataset: {}, setAttribute() {}, textContent: '' }),
        head: { append: (node: unknown) => styles.push(node) },
      } as unknown as Document;
      const loader = createPackLoader({
        registry,
        document,
        importCode: async (text) =>
          (await import(
            /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(text)}`
          )) as unknown,
        shareModules: () => {},
      });
      const result = await withSharedReact(() =>
        loader.load([
          {
            id: 'mui',
            ref: ref!,
            code: code.body,
            data: JSON.parse(data.body) as unknown,
            ...(css !== undefined && { css }),
          },
        ]),
      );
      expect(result.failed).toEqual([]);
      expect(result.loaded).toEqual(['mui']);
      const entries = buildPalette(registry).map((entry) => `${entry.pack}/${entry.name}`);
      // The registry lists by category, not in the adapter's order.
      expect(entries.filter((id) => id.startsWith('mui/')).sort()).toEqual(
        MUI_COMPONENT_NAMES.map((name) => `mui/${name}`).sort(),
      );
      expect(styles).toHaveLength(css === undefined ? 0 : 1);
    },
    60_000,
  );

  it.skipIf(!ENABLED)(`answers a second request from the cache (${REASON})`, async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/packs/builds',
      payload: { adapter: 'mui' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'succeeded', cached: true, ref });
    expect(metaInputs).toHaveLength(1);
  });
});
