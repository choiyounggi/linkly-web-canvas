// Real Docker + Redis: uploads fixtures/repos/vendor-acme as a source, asks
// for a project pack of its StatusBadge through the HTTP route, lets the
// BullMQ worker resolve clsx and build in a container, then runs the bundle in
// Node with a shared React. Runs only with LINKLY_DOCKER_TESTS=1 (same Redis
// setup and cleanup as mui.docker.test.ts).

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { PackRef } from '@linkly/ir';
import { DiskPackStorage, DockerRunner } from '@linkly/pack-builder';
import {
  exportKey,
  PACK_EXPORTS,
  PACK_FILES,
  packFilePath,
  SHARED_GLOBAL,
  type PackFile,
} from '@linkly/registry';
import type { Worker } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as JsxDevRuntime from 'react/jsx-dev-runtime';
import * as JsxRuntime from 'react/jsx-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { DiskProjectFiles } from '../sources/project-files';
import { zipOf } from '../sources/test-zips';
import { PACK_ADAPTERS } from './adapters';
import { PROJECT_ADAPTER_VERSION, PROJECT_PACK_ID } from './project';
import { BullPackBuildQueue, startPackBuildWorker, type PackBuildStatus } from './queue';

const ENABLED = process.env['LINKLY_DOCKER_TESTS'] === '1';
const REASON = 'needs Docker and network: set LINKLY_DOCKER_TESTS=1';
const run = promisify(execFile);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const ACME = path.join(repoRoot, 'fixtures/repos/vendor-acme');
const TMP = path.join(
  repoRoot,
  '.claude/tmp/pack-builder-test',
  `project-${process.pid}-${randomUUID().slice(0, 8)}`,
);
const REDIS_NAME = `linkly-pack-test-redis-${randomUUID().slice(0, 8)}`;
const BUILD_WAIT_MS = 10 * 60 * 1000;
const BADGE_KEY = exportKey('@/vendor/acme/src/components/StatusBadge', 'StatusBadge');

const SHARED = {
  react: React,
  'react/jsx-runtime': JsxRuntime,
  'react/jsx-dev-runtime': JsxDevRuntime,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
};

const REQUEST = {
  components: [
    {
      source: 'acme',
      file: 'src/vendor/acme/src/components/StatusBadge.tsx',
      name: 'StatusBadge',
      label: '상태 배지',
      category: 'acme',
      defaultSize: { width: 'hug', height: 'hug' },
      hiddenProps: [],
    },
  ],
};

/** Every file of the vendor-acme fixture under one top folder, like a GitHub download. */
async function acmeZip(): Promise<Buffer> {
  const entries = await readdir(ACME, { recursive: true, withFileTypes: true });
  const files: Record<string, Buffer> = {};
  for (const entry of entries.filter((e) => e.isFile())) {
    const full = path.join(entry.parentPath, entry.name);
    files[`acme-main/${path.relative(ACME, full).split(path.sep).join('/')}`] =
      await readFile(full);
  }
  return zipOf(files);
}

async function redisHostPort(): Promise<number> {
  const { stdout } = await run('docker', ['port', REDIS_NAME, '6379']);
  const match = /:(\d+)\s*$/m.exec(stdout.trim().split('\n')[0] ?? '');
  if (match === null) throw new Error(`docker port gave no host port: ${stdout}`);
  return Number(match[1]);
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

describe('a project pack from an uploaded source, built with Docker and Redis', () => {
  let app: FastifyInstance;
  let worker: Worker;
  let redisStarted = false;
  let projectId = '';
  let jobId = '';
  let status: PackBuildStatus | undefined;

  beforeAll(async () => {
    if (!ENABLED) return;
    await run('docker', [
      'run',
      '-d',
      '--rm',
      '--name',
      REDIS_NAME,
      '-p',
      '127.0.0.1::6379',
      'redis:7',
    ]);
    redisStarted = true;
    await waitForRedis();
    const url = `redis://127.0.0.1:${await redisHostPort()}`;
    const storage = new DiskPackStorage(path.join(TMP, 'packs'));
    worker = startPackBuildWorker({
      redis: { url },
      adapters: PACK_ADAPTERS,
      storage,
      runner: new DockerRunner(),
      workRoot: path.join(TMP, 'work'),
    });
    app = buildApp({
      packStorage: storage,
      packQueue: new BullPackBuildQueue({ url }),
      projectFiles: new DiskProjectFiles(path.join(TMP, 'projects')),
    });
    const created = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'P' } });
    projectId = created.json<{ id: string }>().id;
    const uploaded = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/sources/acme`,
      headers: { 'content-type': 'application/zip' },
      payload: await acmeZip(),
    });
    expect(uploaded.statusCode).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await worker?.close();
    // Only the container this file started.
    if (redisStarted) await run('docker', ['stop', REDIS_NAME]);
    await rm(TMP, { recursive: true, force: true });
  }, 60_000);

  async function requestBuild(): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/pack/builds`,
      payload: REQUEST,
    });
    expect(res.statusCode).toBe(202);
    return res.json<{ jobId: string }>().jobId;
  }

  async function waitForBuild(id: string): Promise<PackBuildStatus> {
    const until = Date.now() + BUILD_WAIT_MS;
    while (Date.now() < until) {
      const res = await app.inject({
        method: 'GET',
        url: `/packs/builds/${encodeURIComponent(id)}`,
      });
      const current = res.json<PackBuildStatus>();
      if (current.state === 'succeeded' || current.state === 'failed') return current;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`build ${id} did not finish in ${BUILD_WAIT_MS} ms`);
  }

  async function packFile(ref: PackRef, file: PackFile): Promise<{ status: number; body: string }> {
    const res = await app.inject({
      method: 'GET',
      url: packFilePath(PROJECT_PACK_ID, ref.version, PROJECT_ADAPTER_VERSION, file),
    });
    return { status: res.statusCode, body: res.body };
  }

  it.skipIf(!ENABLED)(
    `resolves clsx to an exact 2.x and versions the pack 1.0.0-r<hex12> (${REASON})`,
    async () => {
      const started = Date.now();
      jobId = await requestBuild();
      status = await waitForBuild(jobId);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      expect(status.error).toBeUndefined();
      expect(status.state).toBe('succeeded');
      expect(status.dependencies?.['clsx']).toMatch(/^2\.\d+\.\d+$/);
      expect(Object.keys(status.dependencies ?? {})).toEqual(['clsx']);
      expect(status.ref?.version).toMatch(/^1\.0\.0-r[0-9a-f]{12}$/);
      expect(status.ref?.adapter).toBe(PROJECT_ADAPTER_VERSION);
      const code = await packFile(status.ref!, PACK_FILES.code);
      expect(code.status).toBe(200);
      console.log(
        `[project.docker] build ${seconds} s, pack.js ${Buffer.byteLength(code.body)} bytes, clsx ${status.dependencies?.['clsx']}`,
      );
    },
    BUILD_WAIT_MS + 30_000,
  );

  it.skipIf(!ENABLED)(
    `pack.js in Node with a shared React exports StatusBadge; its CSS Modules class is in pack.css (${REASON})`,
    async () => {
      const ref = status?.ref;
      expect(ref).toBeDefined();
      const code = await packFile(ref!, PACK_FILES.code);
      const css = await packFile(ref!, PACK_FILES.css);
      expect(css.status).toBe(200);
      expect(ref!.cssSha256).toMatch(/^[0-9a-f]{64}$/);
      const file = path.join(TMP, 'imported-project-pack.mjs');
      await mkdir(TMP, { recursive: true });
      await writeFile(file, code.body);
      const holder = globalThis as Record<string, unknown>;
      holder[SHARED_GLOBAL] = SHARED;
      let markup: string;
      try {
        const pack = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
        const table = pack[PACK_EXPORTS] as Record<string, unknown>;
        const StatusBadge = table[BADGE_KEY];
        expect(typeof StatusBadge).toBe('function');
        markup = renderToStaticMarkup(
          React.createElement(StatusBadge as React.FC<{ status: string; label: string }>, {
            status: 'ok',
            label: '정상',
          }),
        );
      } finally {
        delete holder[SHARED_GLOBAL];
      }
      expect(markup).toContain('정상');
      const classes = /class="([^"]+)"/.exec(markup)?.[1]?.split(/\s+/) ?? [];
      // Two classes (badge and ok), each renamed by CSS Modules and defined in pack.css.
      expect(classes).toHaveLength(2);
      for (const name of classes) {
        expect(name).not.toBe('badge');
        expect(css.body).toContain(`.${name}`);
      }
    },
    60_000,
  );

  it.skipIf(!ENABLED)(
    `the same request again → the same job id and version, from the stored build (${REASON})`,
    async () => {
      const again = await requestBuild();
      expect(again).toBe(jobId);
      const second = await waitForBuild(again);
      expect(second.state).toBe('succeeded');
      expect(second.ref).toEqual(status?.ref);
      expect(second.dependencies).toEqual(status?.dependencies);
      expect(second.log).toContain('already built');
    },
    BUILD_WAIT_MS + 30_000,
  );
  // No container is left: check `docker ps -a --filter name=linkly-pack` after
  // the run. A check in here would see the other Docker test files' builds.
});
