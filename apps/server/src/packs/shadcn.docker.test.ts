// Real Docker + Redis: builds the real shadcn adapter through the HTTP routes
// and the BullMQ worker. This is where Tailwind's native module (oxide) has to
// load in the container although npm ran with --ignore-scripts. Then checks
// pack.js in Node and what pack.css may touch on the canvas. Runs only with
// LINKLY_DOCKER_TESTS=1 (same Redis and cleanup as mui.docker.test.ts).

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
import { shadcnAdapter } from '@linkly/pack-shadcn';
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
import postcss, { type AtRule, type ChildNode, type Container, type Document } from 'postcss';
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
  `shadcn-${process.pid}-${randomUUID().slice(0, 8)}`,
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

type Parent = Container<ChildNode> | Document | undefined;

/** The at-rules around a node, outermost first, as `@layer theme`. */
function atRulesAround(node: ChildNode): string[] {
  const names: string[] = [];
  for (let up = node.parent as Parent; up !== undefined; up = up.parent as Parent) {
    if (up.type === 'atrule') names.unshift(`@${(up as AtRule).name} ${(up as AtRule).params}`);
  }
  return names;
}

/** Tailwind theme variables declared anywhere but in `@layer theme`. */
function themeVarsOutsideTheme(css: string): string[] {
  const found: string[] = [];
  postcss.parse(css).walkDecls(/^--(color|radius|font)-/, (decl) => {
    if (atRulesAround(decl)[0] !== '@layer theme') found.push(decl.prop);
  });
  return found;
}

/**
 * Selectors that style elements which are not shadcn's: no class and no
 * `[data-slot]`. A rule that only sets custom properties is not one (`:root`,
 * and Tailwind's own `@layer properties { * { --tw-…: … } }`).
 */
function globalSelectors(css: string): string[] {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (rule.parent?.type === 'rule') return; // nested: its parent is the scope
    if (atRulesAround(rule).some((name) => name.startsWith('@keyframes'))) return;
    const styles = rule.nodes.some((node) => node.type !== 'decl' || !node.prop.startsWith('--'));
    if (!styles) return;
    found.push(...rule.selectors.filter((selector) => !/\.|\[data-slot/.test(selector)));
  });
  return found;
}

/** The host port Docker picked for the test Redis (`-p 127.0.0.1::6379`). */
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

describe('the pack.css checks', () => {
  it('see a preflight and a theme variable outside the theme layer (error)', () => {
    const css =
      '@layer theme{:root{--color-primary:red}}@layer base{*,::before{border:0}body{margin:0}:root{--radius-md:1px}}.a{--color-x:red}';
    expect(globalSelectors(css)).toEqual(['*', '::before', 'body']);
    expect(themeVarsOutsideTheme(css)).toEqual(['--radius-md', '--color-x']);
  });

  it('let shadcn elements, utilities, keyframes and custom properties through (boundary)', () => {
    const css =
      '@layer properties{*,::before{--tw-shadow:0}}:where([data-slot]){margin:0}.a{color:red;&:hover{color:blue}}@keyframes in{from{opacity:0}}';
    expect(globalSelectors(css)).toEqual([]);
    expect(themeVarsOutsideTheme('')).toEqual([]);
  });
});

describe('the real shadcn pack, built with Docker and Redis', () => {
  let app: FastifyInstance;
  let worker: Worker;
  let redisStarted = false;
  /** esbuild metafile inputs of each finished container run. */
  const metaInputs: string[][] = [];
  let ref: PackRef | undefined;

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

  async function packFile(file: PackFile): Promise<string> {
    const res = await app.inject({
      method: 'GET',
      url: packFilePath('shadcn', shadcnAdapter.pack.version, shadcnAdapter.adapterVersion, file),
    });
    expect(res.statusCode, file).toBe(200);
    return res.body;
  }

  it.skipIf(!ENABLED)(
    `builds shadcn@${shadcnAdapter.pack.version} with its CSS and without React inside (${REASON})`,
    async () => {
      const started = Date.now();
      const queued = await app.inject({
        method: 'POST',
        url: '/packs/builds',
        payload: { adapter: 'shadcn' },
      });
      expect(queued.statusCode).toBe(202);
      const status = await waitForBuild(queued.json<{ jobId: string }>().jobId);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      expect(status.error).toBeUndefined();
      expect(status.state).toBe('succeeded');
      ref = status.ref;
      expect(ref?.cssSha256).toMatch(/^[0-9a-f]{64}$/);

      expect(metaInputs).toHaveLength(1);
      const inputs = metaInputs[0]!;
      expect(inputs.some((input) => input.startsWith('src/components/ui/'))).toBe(true);
      expect(bundledSharedInputs(inputs)).toEqual([]);
      const js = Buffer.byteLength(await packFile(PACK_FILES.code));
      const css = Buffer.byteLength(await packFile(PACK_FILES.css));
      console.log(`[shadcn.docker] build ${seconds} s, pack.js ${js} bytes, pack.css ${css} bytes`);
    },
    BUILD_WAIT_MS + 30_000,
  );

  it.skipIf(!ENABLED)(
    `pack.js run in Node with a shared React exports all ten components (${REASON})`,
    async () => {
      expect(ref).toBeDefined();
      const file = path.join(TMP, 'imported-shadcn-pack.mjs');
      await mkdir(TMP, { recursive: true });
      await writeFile(file, await packFile(PACK_FILES.code));
      const holder = globalThis as Record<string, unknown>;
      holder[SHARED_GLOBAL] = SHARED;
      let table: Record<string, unknown>;
      try {
        const pack = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
        table = pack[PACK_EXPORTS] as Record<string, unknown>;
      } finally {
        delete holder[SHARED_GLOBAL];
      }
      const keys = shadcnAdapter.pack.components.map(({ manifest }) =>
        exportKey(manifest.importPath, manifest.exportName ?? manifest.name),
      );
      expect(keys).toHaveLength(10);
      for (const key of keys) expect(typeof table[key], key).toBe('function');
    },
    60_000,
  );

  it.skipIf(!ENABLED)(
    `pack.css has the utilities, keeps theme variables in @layer theme and styles only shadcn elements (${REASON})`,
    async () => {
      expect(ref).toBeDefined();
      const css = await packFile(PACK_FILES.css);
      expect(css).toContain('.bg-primary');
      // `@theme inline` puts var(--primary) into the utilities, so --color-primary
      // is not declared at all; the layer itself (--spacing, --text-…) is there.
      expect(css).toContain('@layer theme{');
      expect(css).not.toContain('--color-primary:');
      expect(themeVarsOutsideTheme(css)).toEqual([]);
      expect(css).toContain(':where([data-slot]');
      expect(globalSelectors(css)).toEqual([]);
    },
    60_000,
  );
});
