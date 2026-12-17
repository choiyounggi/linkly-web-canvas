import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheKey, DiskPackStorage, storageKey, type PackStorage } from '@linkly/pack-builder';
import { PACK_FILES, packFilePath, type PackAdapter } from '@linkly/registry';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import type { PackBuildQueue, PackBuildStatus } from './queue';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
// Scratch storage in the git-ignored .claude/tmp at the repo root, one folder per test process.
const TMP = path.join(
  repoRoot,
  '.claude/tmp/pack-builder-test',
  `${process.pid}-${randomUUID().slice(0, 8)}`,
);

const adapter: PackAdapter = {
  id: '@demo/ui',
  adapterVersion: '0.1.0',
  install: { '@demo/ui': '1.2.3' },
  pack: {
    id: '@demo/ui',
    version: '1.2.3',
    dependencies: { '@demo/ui': '1.2.3' },
    components: [
      {
        component: null,
        manifest: {
          name: 'Button',
          category: 'input',
          importPath: '@demo/ui',
          props: {},
          style: { target: 'style' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: false,
        },
      },
    ],
  },
};
const KEY = storageKey(cacheKey(adapter));
const CODE = 'export const linklyExports = {};';
const CSS = '.a{color:red}';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** A queue kept in memory: records enqueues, answers status from a map. */
class FakeQueue implements PackBuildQueue {
  readonly enqueued: { jobId: string; adapterId: string }[] = [];
  readonly statuses = new Map<string, PackBuildStatus>();
  closed = false;
  async enqueue(jobId: string, adapterId: string) {
    this.enqueued.push({ jobId, adapterId });
    if (!this.statuses.has(jobId)) this.statuses.set(jobId, { state: 'queued', log: '' });
  }
  async status(jobId: string) {
    return this.statuses.get(jobId);
  }
  async close() {
    this.closed = true;
  }
}

async function storePack(storage: PackStorage, withCss: boolean) {
  await storage.write(KEY, PACK_FILES.code, Buffer.from(CODE));
  if (withCss) await storage.write(KEY, PACK_FILES.css, Buffer.from(CSS));
  await storage.write(KEY, PACK_FILES.data, Buffer.from(JSON.stringify(adapter.pack)));
}

describe('pack routes', () => {
  let app: FastifyInstance;
  let queue: FakeQueue;
  let storage: DiskPackStorage;

  beforeEach(() => {
    queue = new FakeQueue();
    storage = new DiskPackStorage(TMP);
    app = buildApp({
      packAdapters: new Map([[adapter.id, adapter]]),
      packStorage: storage,
      packQueue: queue,
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(TMP, { recursive: true, force: true });
  });

  const postBuild = (payload: object) =>
    app.inject({ method: 'POST', url: '/packs/builds', payload });
  const fileUrl = (file: (typeof PACK_FILES)[keyof typeof PACK_FILES]) =>
    packFilePath(adapter.pack.id, adapter.pack.version, adapter.adapterVersion, file);

  it('POST /packs/builds → 202 { jobId, state: queued } and queues the cache key', async () => {
    const res = await postBuild({ adapter: '@demo/ui' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ jobId: '@demo/ui@1.2.3+0.1.0', state: 'queued' });
    expect(queue.enqueued).toEqual([{ jobId: '@demo/ui@1.2.3+0.1.0', adapterId: '@demo/ui' }]);
  });

  it('POST /packs/builds with a stored pack → 200 cached, nothing queued', async () => {
    await storePack(storage, true);
    const res = await postBuild({ adapter: '@demo/ui' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      state: 'succeeded',
      cached: true,
      ref: { version: '1.2.3', adapter: '0.1.0', sha256: sha(CODE), cssSha256: sha(CSS) },
    });
    expect(queue.enqueued).toEqual([]);
  });

  it('POST /packs/builds for an unknown adapter → 404 UNKNOWN_ADAPTER', async () => {
    const res = await postBuild({ adapter: 'mui' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'UNKNOWN_ADAPTER' });
  });

  it.each([
    ['no adapter', {}],
    ['an empty adapter', { adapter: '' }],
    ['an adapter with spaces', { adapter: 'a b' }],
    ['an extra field', { adapter: '@demo/ui', force: true }],
  ])('POST /packs/builds with %s → 400 INVALID_REQUEST', async (_label, payload) => {
    const res = await postBuild(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST' });
  });

  it('GET /packs/builds/:jobId → the job status, the id URL-encoded', async () => {
    queue.statuses.set('@demo/ui@1.2.3+0.1.0', {
      state: 'failed',
      error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
      log: 'npm error 404',
    });
    const res = await app.inject({
      method: 'GET',
      url: `/packs/builds/${encodeURIComponent('@demo/ui@1.2.3+0.1.0')}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      state: 'failed',
      error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
      log: 'npm error 404',
    });
  });

  it('GET /packs/builds/:jobId for an unknown job → 404 BUILD_NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/packs/builds/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'BUILD_NOT_FOUND' });
  });

  it.each([
    [PACK_FILES.code, 'text/javascript; charset=utf-8', CODE],
    [PACK_FILES.css, 'text/css; charset=utf-8', CSS],
    [PACK_FILES.data, 'application/json', JSON.stringify(adapter.pack)],
  ] as const)('GET %s at packFilePath → 200, its type, immutable', async (file, type, body) => {
    await storePack(storage, true);
    const res = await app.inject({ method: 'GET', url: fileUrl(file) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe(type);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.body).toBe(body);
  });

  it('GET pack.css of a pack without CSS → 404 PACK_NOT_FOUND', async () => {
    await storePack(storage, false);
    const res = await app.inject({ method: 'GET', url: fileUrl(PACK_FILES.css) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'PACK_NOT_FOUND' });
  });

  it('GET pack.js before pack.json is stored (unfinished build) → 404', async () => {
    await storage.write(KEY, PACK_FILES.code, Buffer.from(CODE));
    const res = await app.inject({ method: 'GET', url: fileUrl(PACK_FILES.code) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'PACK_NOT_FOUND' });
  });

  it('GET with a .. file segment: URL normalization keeps it from reaching the route → 404', async () => {
    await storePack(storage, true);
    const url = fileUrl(PACK_FILES.code).replace(/pack\.js$/, '..');
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain(CODE);
  });

  it.each(['meta.json', 'package.json', '.pack.js.tmp', 'pack.js.tmp'])(
    'GET a file name outside PACK_FILES (%s) → 404 PACK_NOT_FOUND',
    async (file) => {
      await storePack(storage, true);
      const url = fileUrl(PACK_FILES.code).replace(/pack\.js$/, encodeURIComponent(file));
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'PACK_NOT_FOUND' });
    },
  );

  it.each([
    ['a version range', '/packs/demo/^1.2.3/0.1.0/pack.js'],
    ['a tag as adapter version', '/packs/demo/1.2.3/latest/pack.js'],
    ['an id with a space', '/packs/a%20b/1.2.3/0.1.0/pack.js'],
  ])('GET a pack file with %s → 400 INVALID_REQUEST', async (_label, url) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST' });
  });

  it('closes the build queue when the app closes', async () => {
    await app.close();
    expect(queue.closed).toBe(true);
  });
});

describe('pack routes without REDIS_URL', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    app = buildApp({
      packAdapters: new Map([[adapter.id, adapter]]),
      packStorage: new DiskPackStorage(TMP),
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(TMP, { recursive: true, force: true });
  });

  it('answers 503 PACK_BUILDS_DISABLED on both build routes', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/packs/builds',
      payload: { adapter: '@demo/ui' },
    });
    expect(post.statusCode).toBe(503);
    expect(post.json()).toEqual({ error: 'PACK_BUILDS_DISABLED' });
    const get = await app.inject({ method: 'GET', url: '/packs/builds/x' });
    expect(get.statusCode).toBe(503);
  });

  it('still serves stored pack files', async () => {
    await storePack(new DiskPackStorage(TMP), false);
    const url = packFilePath(adapter.pack.id, '1.2.3', '0.1.0', PACK_FILES.code);
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(CODE);
  });
});
