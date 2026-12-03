import { randomUUID } from 'node:crypto';
import type { Op } from '@linkly/ir';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { BODY_LIMIT_BYTES, buildApp } from '../app';
import { MAX_BATCH_OPS } from './routes';

const token = (name: string): Op => ({
  t: 'setToken',
  name,
  value: { type: 'string', value: 'v' },
});
const untoken = (name: string): Op => ({ t: 'setToken', name, value: null });

describe('project routes (in-memory)', () => {
  let app: FastifyInstance;
  let projectId: string;

  beforeEach(async () => {
    app = buildApp();
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: ' Site ' } });
    projectId = res.json<{ id: string }>().id;
  });

  afterEach(async () => {
    await app.close();
  });

  const postOps = (payload: unknown, id = projectId) =>
    app.inject({ method: 'POST', url: `/projects/${id}/ops`, payload: payload as object });

  const validBatch = (extra: object = {}) => ({
    baseVersion: 0,
    clientId: 'client-a',
    batchId: randomUUID(),
    ops: [token('a')],
    inverses: [untoken('a')],
    ...extra,
  });

  it('POST /projects → 201 { id, name, version: 0 } with a trimmed name', async () => {
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: ' New ' } });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(Object.keys(body)).toEqual(['id', 'name', 'version']);
    expect(body).toMatchObject({ name: 'New', version: 0 });
    expect(body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it.each([
    ['no body', undefined],
    ['blank name', { name: '   ' }],
    ['name too long', { name: 'x'.repeat(201) }],
    ['unknown field', { name: 'ok', owner: 'me' }],
  ])('POST /projects with %s → 400 INVALID_REQUEST', async (_label, payload) => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      ...(payload === undefined ? {} : { payload }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST' });
  });

  it('GET /projects/:id → 200 { id, name, version, document }', async () => {
    const res = await app.inject({ method: 'GET', url: `/projects/${projectId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body)).toEqual(['id', 'name', 'version', 'document']);
    expect(body).toMatchObject({ id: projectId, name: 'Site', version: 0 });
    expect(body.document.schemaVersion).toBe(1);
  });

  it('POST /projects/:id/ops → 200 { version }', async () => {
    const res = await postOps(validBatch());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: 1 });
  });

  it.each(['GET', 'POST'] as const)('%s with an id that is not a uuid → 400', async (method) => {
    const res =
      method === 'GET'
        ? await app.inject({ method, url: '/projects/not-a-uuid' })
        : await postOps(validBatch(), 'not-a-uuid');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST', issues: [{ path: 'id' }] });
  });

  it('unknown project → 404 PROJECT_NOT_FOUND on GET and on POST ops', async () => {
    const missing = randomUUID();
    const get = await app.inject({ method: 'GET', url: `/projects/${missing}` });
    expect(get.statusCode).toBe(404);
    expect(get.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
    const post = await postOps(validBatch(), missing);
    expect(post.statusCode).toBe(404);
    expect(post.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
  });

  it.each([
    ['empty ops', { ops: [], inverses: [] }, 'ops'],
    ['ops and inverses of different length', { inverses: [] }, 'inverses'],
    ['an op that breaks the schema', { ops: [{ t: 'explode' }] }, 'ops.0.t'],
    ['a negative baseVersion', { baseVersion: -1 }, 'baseVersion'],
    ['a fractional baseVersion', { baseVersion: 1.5 }, 'baseVersion'],
    ['a batchId that is not a uuid', { batchId: 'b1' }, 'batchId'],
    ['an empty clientId', { clientId: '' }, 'clientId'],
  ])('POST ops with %s → 400 naming the field', async (_label, extra, path) => {
    const res = await postOps(validBatch(extra));
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: string; issues: { path: string }[] }>();
    expect(body.error).toBe('INVALID_REQUEST');
    expect(body.issues.map((i) => i.path)).toContain(path);
  });

  it(`accepts ${MAX_BATCH_OPS} ops in one batch and rejects ${MAX_BATCH_OPS + 1}`, async () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    const max = await postOps(
      validBatch({
        ops: names(MAX_BATCH_OPS).map(token),
        inverses: names(MAX_BATCH_OPS).map(untoken),
      }),
    );
    expect(max.statusCode).toBe(200);
    expect(max.json()).toEqual({ version: MAX_BATCH_OPS });
    const over = await postOps(
      validBatch({
        baseVersion: MAX_BATCH_OPS,
        ops: names(MAX_BATCH_OPS + 1).map(token),
        inverses: names(MAX_BATCH_OPS + 1).map(untoken),
      }),
    );
    expect(over.statusCode).toBe(400);
  });

  it('a body over 2 MB → 413 PAYLOAD_TOO_LARGE', async () => {
    const big = 'x'.repeat(BODY_LIMIT_BYTES);
    const res = await postOps(validBatch({ ops: [{ ...token('a'), name: big }] }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'PAYLOAD_TOO_LARGE' });
  });

  it("a valid body between Fastify's 1 MiB default and the 2 MiB limit → 200", async () => {
    const root = (await app.inject({ method: 'GET', url: `/projects/${projectId}` })).json<{
      document: { pages: Record<string, { root: string }> };
    }>().document.pages;
    const rootId = Object.values(root)[0]?.root as string;
    const text = 'x'.repeat(1.5 * 1024 * 1024);
    const payload = validBatch({
      ops: [
        {
          t: 'insert',
          parent: rootId,
          index: 0,
          nodes: [
            {
              id: 'long',
              kind: 'text',
              props: {},
              layout: { mode: 'none' },
              style: {},
              children: [],
            },
          ],
        },
        { t: 'setText', id: 'long', text },
      ],
      inverses: [
        { t: 'remove', id: 'long' },
        { t: 'setText', id: 'long', text: null },
      ],
    });
    const size = Buffer.byteLength(JSON.stringify(payload));
    expect(size).toBeGreaterThan(1024 * 1024);
    expect(size).toBeLessThan(BODY_LIMIT_BYTES);
    const res = await postOps(payload);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: 2 });
  });

  it("a body that is not valid JSON → 400 BAD_REQUEST without Fastify's message", async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/ops`,
      headers: { 'content-type': 'application/json' },
      payload: '{"baseVersion":',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'BAD_REQUEST' });
    expect(res.body).not.toMatch(/json|unexpected|body/i);
  });

  it('an unsupported content type → 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/ops`,
      headers: { 'content-type': 'text/xml' },
      payload: '<ops/>',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({ error: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('a repository failure → 500 INTERNAL_ERROR without details', async () => {
    const failing = buildApp({
      repository: {
        createProject: () => Promise.reject(new Error('db password is hunter2')),
        getProject: () => Promise.reject(new Error('boom')),
        appendOps: () => Promise.reject(new Error('boom')),
        close: () => Promise.resolve(),
      },
    });
    const res = await failing.inject({ method: 'POST', url: '/projects', payload: { name: 'x' } });
    await failing.close();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'INTERNAL_ERROR' });
  });
});
