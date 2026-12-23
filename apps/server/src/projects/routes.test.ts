import { randomUUID } from 'node:crypto';
import type { Op } from '@linkly/ir';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { BODY_LIMIT_BYTES, buildApp } from '../app';
import { InMemoryProjectRepository } from './memory-repository';
import { MAX_BATCH_OPS, MAX_OPLOG_ROWS } from './routes';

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
        listOpLog: () => Promise.reject(new Error('boom')),
        listOpsFrom: () => Promise.reject(new Error('boom')),
        listCloses: () => Promise.reject(new Error('boom')),
        addClose: () => Promise.reject(new Error('boom')),
        createVersion: () => Promise.reject(new Error('boom')),
        listVersions: () => Promise.reject(new Error('boom')),
        getVersion: () => Promise.reject(new Error('boom')),
        close: () => Promise.resolve(),
      },
    });
    const res = await failing.inject({ method: 'POST', url: '/projects', payload: { name: 'x' } });
    const sets = await failing.inject({
      method: 'GET',
      url: `/projects/${randomUUID()}/changesets`,
    });
    await failing.close();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'INTERNAL_ERROR' });
    expect(sets.statusCode).toBe(500);
    expect(sets.json()).toEqual({ error: 'INTERNAL_ERROR' });
  });
});

describe('GET /projects/:id/oplog (in-memory)', () => {
  let app: FastifyInstance;
  let repository: InMemoryProjectRepository;
  let projectId: string;

  beforeEach(async () => {
    repository = new InMemoryProjectRepository();
    app = buildApp({ repository });
    projectId = (await repository.createProject('Site')).id;
  });

  afterEach(async () => {
    await app.close();
  });

  const read = (query: string, id = projectId) =>
    app.inject({ method: 'GET', url: `/projects/${id}/oplog${query}` });
  const append = (baseVersion: number, names: string[]) =>
    repository.appendOps(projectId, {
      baseVersion,
      clientId: 'c',
      batchId: randomUUID(),
      ops: names.map(token),
      inverses: names.map(untoken),
    });

  it('answers every op from `from` on with its inverse, and none past the head', async () => {
    await append(0, ['a', 'b']);
    expect((await read('?from=1')).json()).toEqual({
      headSeq: 2,
      entries: [
        { seq: 1, op: token('a'), inverse: untoken('a') },
        { seq: 2, op: token('b'), inverse: untoken('b') },
      ],
    });
    const past = await read('?from=3');
    expect(past.statusCode).toBe(200);
    expect(past.json()).toEqual({ headSeq: 2, entries: [] });
  });

  it.each(['', '?from=0', '?from=-1', '?from=1.5', '?from=x', '?from=9007199254740993', '?from='])(
    'oplog%s → 400 INVALID_REQUEST',
    async (query) => {
      const res = await read(query);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST', issues: [{ path: 'from' }] });
    },
  );

  it('an unknown project → 404 PROJECT_NOT_FOUND', async () => {
    const res = await read('?from=1', randomUUID());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
  });

  it(`answers ${MAX_OPLOG_ROWS} rows, and 413 with the count for one more`, async () => {
    const names = Array.from({ length: MAX_OPLOG_ROWS + 1 }, () => 'a');
    expect(await append(0, names)).toMatchObject({ ok: true });
    const over = await read('?from=1');
    expect(over.statusCode).toBe(413);
    expect(over.json()).toEqual({ error: 'OPLOG_TOO_LONG', count: MAX_OPLOG_ROWS + 1 });
    const full = await read('?from=2');
    expect(full.statusCode).toBe(200);
    expect(full.json<{ entries: unknown[] }>().entries).toHaveLength(MAX_OPLOG_ROWS);
  });
});

describe('change set routes (in-memory)', () => {
  let app: FastifyInstance;
  let repository: InMemoryProjectRepository;
  let projectId: string;
  let clock: number;

  beforeEach(async () => {
    clock = 1_000_000;
    const now = () => clock;
    repository = new InMemoryProjectRepository({ now });
    app = buildApp({ repository, now });
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Site' } });
    projectId = res.json<{ id: string }>().id;
  });

  afterEach(async () => {
    await app.close();
  });

  /** setToken ops named `names` on a project at version 0. */
  const postOps = (names: string[], events?: unknown) =>
    app.inject({
      method: 'POST',
      url: `/projects/${projectId}/ops`,
      payload: {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ops: names.map(token),
        inverses: names.map(untoken),
        ...(events === undefined ? {} : { events }),
      },
    });
  const list = (id = projectId) => app.inject({ method: 'GET', url: `/projects/${id}/changesets` });
  const close = (id = projectId) =>
    app.inject({ method: 'POST', url: `/projects/${id}/changesets/close` });

  it.each([
    ['counts that add up to fewer ops', [{ id: 'e1', count: 1, label: 'x' }]],
    ['counts that add up to more ops', [{ id: 'e1', count: 3, label: 'x' }]],
    [
      'the same id twice',
      [
        { id: 'e1', count: 1, label: 'x' },
        { id: 'e1', count: 1, label: 'y' },
      ],
    ],
    ['an empty list', []],
  ])('POST ops with events of %s → 400 naming events', async (_label, events) => {
    const res = await postOps(['a', 'b'], events);
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: string; issues: { path: string }[] }>();
    expect(body.error).toBe('INVALID_REQUEST');
    expect(body.issues.map((i) => i.path)).toContain('events');
  });

  it.each([
    ['an id with a space', { id: 'e 1', count: 1, label: 'x' }, 'events.0.id'],
    ['an id of 65 characters', { id: 'e'.repeat(65), count: 1, label: 'x' }, 'events.0.id'],
    ['an empty label', { id: 'e1', count: 1, label: '' }, 'events.0.label'],
    ['a label of 201 characters', { id: 'e1', count: 1, label: 'x'.repeat(201) }, 'events.0.label'],
    ['a count of 0', { id: 'e1', count: 0, label: 'x' }, 'events.0.count'],
    ['an unknown key', { id: 'e1', count: 1, label: 'x', extra: 1 }, 'events.0'],
  ])('POST ops with an event with %s → 400', async (_label, event, path) => {
    const res = await postOps(['a'], [event]);
    expect(res.statusCode).toBe(400);
    expect(res.json<{ issues: { path: string }[] }>().issues.map((i) => i.path)).toContain(path);
  });

  it('accepts an id of 64 characters and a label of 200', async () => {
    const res = await postOps(['a'], [{ id: 'E_-9'.repeat(16), count: 1, label: 'x'.repeat(200) }]);
    expect(res.statusCode).toBe(200);
    expect((await list()).json<{ changeSets: { name: string }[] }>().changeSets[0]?.name).toBe(
      'x'.repeat(200),
    );
  });

  it('GET and close of an unknown project → 404 PROJECT_NOT_FOUND; a bad id → 400', async () => {
    const missing = randomUUID();
    for (const res of [await list(missing), await close(missing)]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
    }
    expect((await list('nope')).statusCode).toBe(400);
    expect((await close('nope')).statusCode).toBe(400);
  });

  it('a project without ops has no change sets, and closing it writes nothing', async () => {
    expect((await list()).json()).toEqual({ changeSets: [] });
    const res = await close();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ closedAfter: null });
    expect((await list()).json()).toEqual({ changeSets: [] });
  });

  it('lists the newest set first; nothing to close after structural sets', async () => {
    await postOps(
      ['a', 'b'],
      [
        { id: 'e1', count: 1, label: '토큰 a' },
        { id: 'e2', count: 1, label: '토큰 b' },
      ],
    );
    const sets = (await list()).json<{
      changeSets: { id: string; name: string; kind: string; closed: boolean }[];
    }>().changeSets;
    // Both setToken edits are structural: one set each, already closed.
    expect(sets.map((s) => [s.id, s.name, s.kind, s.closed])).toEqual([
      ['2', '토큰 b', 'structural', true],
      ['1', '토큰 a', 'structural', true],
    ]);
    expect((await close()).json()).toEqual({ closedAfter: null });
    expect(await repository.listCloses(projectId)).toEqual([]);
  });

  it('closes an open edit set once: the second close answers null and adds no row', async () => {
    const root = (await app.inject({ method: 'GET', url: `/projects/${projectId}` })).json<{
      document: { pages: Record<string, { root: string }> };
    }>().document.pages;
    const rootId = Object.values(root)[0]?.root as string;
    const style: Op = { t: 'setStyle', id: rootId, patch: { opacity: 0.5 } };
    const unstyle: Op = { t: 'setStyle', id: rootId, patch: { opacity: null } };
    const send = (base: number) =>
      app.inject({
        method: 'POST',
        url: `/projects/${projectId}/ops`,
        payload: {
          baseVersion: base,
          clientId: 'c',
          batchId: randomUUID(),
          ops: [style],
          inverses: [unstyle],
          events: [{ id: `e${base}`, count: 1, label: '스타일' }],
        },
      });
    await send(0);
    const before = (await list()).json<{ changeSets: { closed: boolean }[] }>().changeSets;
    expect(before.map((s) => s.closed)).toEqual([false]);

    expect((await close()).json()).toEqual({ closedAfter: 1 });
    expect(await repository.listCloses(projectId)).toEqual([1]);
    expect((await close()).json()).toEqual({ closedAfter: null });
    expect(await repository.listCloses(projectId)).toEqual([1]);
    expect((await list()).json<{ changeSets: unknown[] }>().changeSets).toEqual([
      expect.objectContaining({ closed: true, opCount: 1 }),
    ]);

    clock += 1000;
    await send(1);
    const after = (await list()).json<{ changeSets: { firstSeq: number; closed: boolean }[] }>()
      .changeSets;
    expect(after.map((s) => [s.firstSeq, s.closed])).toEqual([
      [2, false],
      [1, true],
    ]);
  });
});
