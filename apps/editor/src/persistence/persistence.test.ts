import { applyOps, type CanvasDocument, type Op } from '@linkly/ir';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import {
  createPersistence,
  MAX_BATCH_OPS,
  NEW_PROJECT_NAME,
  NOT_FOUND_NOTICE,
  pairOps,
  readProjectId,
  RELOAD_FAILED_NOTICE,
  withProjectId,
  type FetchLike,
} from './persistence';

const PROJECT = '3f1c2a4e-8b7d-4c1e-9a2b-1234567890ab';
const NEW_PROJECT = '0b6e1d52-77aa-4f0e-8c3d-abcdefabcdef';
const START_VERSION = 7;

interface SentRequest {
  url: string;
  method: string;
  body: {
    baseVersion: number;
    clientId: string;
    batchId: string;
    ops: Op[];
    inverses: Op[];
    name?: string;
  };
}
interface Reply {
  status: number;
  body?: unknown;
}
/** What the fake server does with the next ops request; 'apply' behaves like the real one. */
type OpsReply = Reply | 'network' | 'apply' | (() => Promise<Reply>);

/** Answers like apps/server: stores ops, bumps version by the op count. */
function fakeServer() {
  const requests: SentRequest[] = [];
  const known = new Set([PROJECT]);
  const opsReplies: OpsReply[] = [];
  const getReplies: (Reply | 'network')[] = [];
  const state = { version: START_VERSION, document: smallDocument() as unknown };

  const answer = async (request: SentRequest): Promise<Reply> => {
    if (request.url.endsWith('/ops')) {
      const next = opsReplies.shift() ?? 'apply';
      if (next === 'network') throw new TypeError('Failed to fetch');
      if (typeof next === 'function') return next();
      if (next !== 'apply') return next;
      state.version += request.body.ops.length;
      return { status: 200, body: { version: state.version } };
    }
    if (request.method === 'POST') {
      known.add(NEW_PROJECT);
      return { status: 201, body: { id: NEW_PROJECT, name: request.body.name, version: 0 } };
    }
    const next = getReplies.shift();
    if (next === 'network') throw new TypeError('Failed to fetch');
    if (next !== undefined) return next;
    const id = request.url.split('/').at(-1) ?? '';
    if (!known.has(id)) return { status: 404, body: { error: 'PROJECT_NOT_FOUND' } };
    return {
      status: 200,
      body: { id, name: 'p', version: state.version, document: state.document },
    };
  };

  const fetch: FetchLike = async (url, init) => {
    const request: SentRequest = {
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? ({} as SentRequest['body']) : JSON.parse(String(init.body)),
    };
    requests.push(request);
    const reply = await answer(request);
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    };
  };
  const opsRequests = () => requests.filter((r) => r.url.endsWith('/ops'));
  return { fetch, requests, opsRequests, opsReplies, getReplies, state };
}

async function setup(href = `http://localhost/?project=${PROJECT}`) {
  const store = createEditorStore();
  const server = fakeServer();
  const replaced: string[] = [];
  let batches = 0;
  const persistence = createPersistence({
    store,
    fetch: server.fetch,
    baseUrl: '/api',
    url: { get: () => href, replace: (url) => replaced.push(url) },
    clientId: 'client-1',
    newBatchId: () => `00000000-0000-4000-8000-${String(++batches).padStart(12, '0')}`,
  });
  await persistence.start();
  const state = () => store.getState();
  return { store, state, server, persistence, replaced };
}

const setText = (id: string, text: string): Op => ({ t: 'setText', id, text });
/** Moves 'label' between frames b and a. */
const dragStep = (i: number): Op =>
  i % 2 === 0
    ? { t: 'move', id: 'label', parent: 'b', index: 0 }
    : { t: 'move', id: 'label', parent: 'a', index: 0 };

/** Each inverse, applied right after its op, gives back the doc from before that op. */
function expectPairedInverses(start: CanvasDocument, ops: Op[], inverses: Op[]) {
  expect(inverses).toHaveLength(ops.length);
  let doc = start;
  ops.forEach((op, i) => {
    const after = applyOps(doc, [op]).doc;
    expect(applyOps(after, [inverses[i] as Op]).doc).toEqual(doc);
    doc = after;
  });
  // And all of them, last first, take the end doc back to the start.
  expect(applyOps(doc, [...inverses].reverse()).doc).toEqual(start);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
});

describe('sending ops', () => {
  it('sends three quick dispatches as one batch once 1 s has passed since the last', async () => {
    const { state, server, persistence } = await setup();
    const start = state().doc;
    const ops = [
      setText('label', 'one'),
      { t: 'move', id: 'b', parent: 'a', index: 0 } as Op,
      setText('a1', 'two'),
    ];
    state().dispatch(ops[0] as Op);
    await vi.advanceTimersByTimeAsync(500);
    state().dispatch(ops[1] as Op);
    await vi.advanceTimersByTimeAsync(400);
    state().dispatch(ops[2] as Op);
    expect(persistence.getState().status).toBe('saving');
    await vi.advanceTimersByTimeAsync(999);
    expect(server.opsRequests()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`/api/projects/${PROJECT}/ops`);
    expect(sent[0]?.body).toMatchObject({ baseVersion: START_VERSION, clientId: 'client-1' });
    expect(sent[0]?.body.batchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[0]?.body.ops).toEqual(ops);
    expectPairedInverses(start, sent[0]?.body.ops ?? [], sent[0]?.body.inverses ?? []);
    expect(persistence.getState().status).toBe('saved');
    expect(persistence.hasUnsavedChanges()).toBe(false);
  });

  it('pairs inverses with ops when one dispatch carries several ops', async () => {
    const { state, server } = await setup();
    const start = state().doc;
    const ops = [setText('label', 'x'), dragStep(0), setText('label', 'y')];
    state().dispatch(ops);
    await vi.advanceTimersByTimeAsync(1000);
    const body = server.opsRequests()[0]?.body;
    expect(body?.ops).toEqual(ops);
    expectPairedInverses(start, body?.ops ?? [], body?.inverses ?? []);
  });

  it('sends a 60-move drag once, as the commit, not once per frame', async () => {
    const { state, server } = await setup();
    const start = state().doc;
    state().beginTransaction('drag');
    for (let i = 0; i < 60; i++) {
      state().dispatch(dragStep(i));
      await vi.advanceTimersByTimeAsync(16);
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.opsRequests()).toHaveLength(0);

    state().commitTransaction();
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.ops).toHaveLength(60);
    expectPairedInverses(start, sent[0]?.body.ops ?? [], sent[0]?.body.inverses ?? []);
  });

  it('sends nothing for a cancelled transaction', async () => {
    const { state, server, persistence } = await setup();
    state().beginTransaction('drag');
    for (let i = 0; i < 5; i++) state().dispatch(dragStep(i));
    state().cancelTransaction();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.opsRequests()).toHaveLength(0);
    expect(persistence.getState().status).toBe('saved');
  });

  it('sends undo and redo as their own batches', async () => {
    const { state, server } = await setup();
    const op = setText('label', 'changed');
    state().dispatch(op);
    await vi.advanceTimersByTimeAsync(1000);
    state().undo();
    await vi.advanceTimersByTimeAsync(1000);
    state().redo();
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent.map((b) => b.ops)).toEqual([[op], [setText('label', 'Hello')], [op]]);
    expect(sent.map((b) => b.inverses)).toEqual([
      [setText('label', 'Hello')],
      [op],
      [setText('label', 'Hello')],
    ]);
    expect(sent.map((b) => b.baseVersion)).toEqual([7, 8, 9]);
  });

  it(`splits ${MAX_BATCH_OPS + 1} ops into two batches sent in order`, async () => {
    const { state, server } = await setup();
    const ops = Array.from({ length: MAX_BATCH_OPS + 1 }, (_, i) => setText('label', `v${i}`));
    state().dispatch(ops);
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.ops).toEqual(ops.slice(0, MAX_BATCH_OPS));
    expect(sent[1]?.ops).toEqual(ops.slice(MAX_BATCH_OPS));
    expect(sent[0]?.baseVersion).toBe(START_VERSION);
    expect(sent[1]?.baseVersion).toBe(START_VERSION + MAX_BATCH_OPS);
    // The last op's inverse restores the text the op before it set.
    expect(sent[1]?.inverses).toEqual([setText('label', `v${MAX_BATCH_OPS - 1}`)]);
    expect(sent[0]?.batchId).not.toBe(sent[1]?.batchId);
  });

  it('sends an op made during a request in the next batch, based on that response', async () => {
    const { state, server, persistence } = await setup();
    let release: (reply: Reply) => void = () => {};
    server.opsReplies.push(() => new Promise<Reply>((resolve) => (release = resolve)));
    state().dispatch(setText('label', 'first'));
    await vi.advanceTimersByTimeAsync(1000);
    state().dispatch(setText('label', 'second'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.opsRequests()).toHaveLength(1);

    release({ status: 200, body: { version: 42 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(server.opsRequests()).toHaveLength(2);
    expect(server.opsRequests()[1]?.body).toMatchObject({
      baseVersion: 42,
      ops: [setText('label', 'second')],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(persistence.getState().status).toBe('saved');
  });

  it('ignores an event with no ops', async () => {
    const { state, server, persistence } = await setup();
    expect(state().dispatch([])).toEqual({ ok: true });
    state().dispatch(setText('label', 'Hello')); // same text: no change, no event
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.opsRequests()).toHaveLength(0);
    expect(persistence.getState().status).toBe('saved');
  });
});

describe('failures', () => {
  it('retries a network failure with the same batch after 1 s, then 2 s, and keeps going', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push('network', 'network');
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.opsRequests()).toHaveLength(1);
    expect(persistence.getState().status).toBe('offline');

    await vi.advanceTimersByTimeAsync(999);
    expect(server.opsRequests()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.opsRequests()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.opsRequests()).toHaveLength(2);
    // An op made while retrying waits for the batch in flight.
    state().dispatch(setText('label', 'y'));
    await vi.advanceTimersByTimeAsync(1);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((r) => r.body.batchId)).size).toBe(1);
    expect(sent.map((r) => r.body.ops)).toEqual(Array(3).fill([setText('label', 'x')]));
    expect(persistence.getState().status).toBe('saving');

    await vi.advanceTimersByTimeAsync(1000);
    expect(server.opsRequests()[3]?.body).toMatchObject({
      baseVersion: START_VERSION + 1,
      ops: [setText('label', 'y')],
    });
    expect(persistence.getState().status).toBe('saved');
  });

  it('retries a 5xx and stretches the wait to 30 s at most', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push(...Array<OpsReply>(8).fill({ status: 503 }));
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    const gaps: number[] = [];
    let last = Date.now();
    while (server.opsRequests().length < 9) {
      const before = server.opsRequests().length;
      await vi.advanceTimersByTimeAsync(1000);
      if (server.opsRequests().length > before) {
        gaps.push(Date.now() - last);
        last = Date.now();
      }
    }
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(persistence.getState().status).toBe('saved');
  });

  it('stops on a version conflict and reload takes the server document', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status: 409, body: { error: 'VERSION_CONFLICT', currentVersion: 9 } });
    state().dispatch(setText('label', 'mine'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.getState().status).toBe('conflict');

    state().dispatch(setText('label', 'more'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.opsRequests()).toHaveLength(1);
    expect(persistence.hasUnsavedChanges()).toBe(true);

    server.state.version = 9;
    await persistence.reload();
    expect(state().doc.nodes['label']?.text).toBe('Hello');
    expect(persistence.getState().status).toBe('saved');
    expect(persistence.hasUnsavedChanges()).toBe(false);
    state().dispatch(setText('label', 'after'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.opsRequests()[1]?.body).toMatchObject({ baseVersion: 9 });
  });

  it('keeps the conflict and the kept ops when reload fails', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status: 409, body: { error: 'VERSION_CONFLICT', currentVersion: 9 } });
    state().dispatch(setText('label', 'mine'));
    await vi.advanceTimersByTimeAsync(1000);
    server.getReplies.push('network');
    await persistence.reload();
    expect(persistence.getState()).toMatchObject({
      status: 'conflict',
      notice: RELOAD_FAILED_NOTICE,
    });
    expect(state().doc.nodes['label']?.text).toBe('mine');
    expect(persistence.hasUnsavedChanges()).toBe(true);
  });

  it.each([
    ['422 INVALID_OP', { status: 422, body: { error: 'INVALID_OP', code: 'NODE_NOT_FOUND' } }],
    ['409 BATCH_ID_REUSED', { status: 409, body: { error: 'BATCH_ID_REUSED' } }],
    ['400', { status: 400, body: { error: 'INVALID_REQUEST' } }],
    ['413', { status: 413, body: { error: 'PAYLOAD_TOO_LARGE' } }],
    ['200 without a version', { status: 200, body: {} }],
  ])('marks %s as a save error, does not retry and keeps the ops', async (_name, reply) => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push(reply);
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.getState().status).toBe('error');
    state().dispatch(setText('label', 'y'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(server.opsRequests()).toHaveLength(1);
    expect(persistence.hasUnsavedChanges()).toBe(true);
  });

  it('ignores reload outside a conflict', async () => {
    const { server, persistence } = await setup();
    const before = server.requests.length;
    await persistence.reload();
    expect(server.requests).toHaveLength(before);
  });

  it('stops sending after dispose and ignores a late answer', async () => {
    const { state, server, persistence } = await setup();
    let release: (reply: Reply) => void = () => {};
    server.opsReplies.push(() => new Promise<Reply>((resolve) => (release = resolve)));
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    persistence.dispose();
    release({ status: 200, body: { version: 99 } });
    state().dispatch(setText('label', 'y'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.opsRequests()).toHaveLength(1);
    expect(persistence.getState().status).toBe('saving');
  });
});

describe('start', () => {
  it('loads ?project= into the store with its version', async () => {
    const { state, server, persistence, replaced } = await setup();
    expect(server.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /api/projects/${PROJECT}`,
    ]);
    expect(persistence.getState()).toEqual({
      phase: 'ready',
      status: 'saved',
      projectId: PROJECT,
      notice: null,
    });
    expect(state().doc).toEqual(smallDocument());
    expect(state().docVersion).toBe(0);
    expect(replaced).toEqual([]);
  });

  it.each([
    ['no ?project=', 'http://localhost/'],
    ['a ?project= that is not a UUID', 'http://localhost/?project=abc#top'],
    ['an empty ?project=', 'http://localhost/?project='],
  ])('creates a project for %s and puts its id in the URL', async (_name, href) => {
    const { server, persistence, replaced } = await setup(href);
    expect(server.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST /api/projects',
      `GET /api/projects/${NEW_PROJECT}`,
    ]);
    expect(server.requests[0]?.body).toEqual({ name: NEW_PROJECT_NAME });
    expect(replaced).toHaveLength(1);
    expect(readProjectId(`http://localhost${replaced[0]}`)).toBe(NEW_PROJECT);
    expect(persistence.getState()).toMatchObject({ projectId: NEW_PROJECT, notice: null });
  });

  it('creates a new project with a notice when ?project= is not found', async () => {
    const missing = '11111111-2222-4333-8444-555555555555';
    const { persistence, replaced } = await setup(`http://localhost/?project=${missing}`);
    expect(persistence.getState()).toMatchObject({
      phase: 'ready',
      projectId: NEW_PROJECT,
      notice: NOT_FOUND_NOTICE,
    });
    expect(replaced).toEqual([`/?project=${NEW_PROJECT}`]);
  });

  it('fails the load on a network error and loads on the next start()', async () => {
    const store = createEditorStore();
    const server = fakeServer();
    server.getReplies.push('network');
    const persistence = createPersistence({
      store,
      fetch: server.fetch,
      baseUrl: '/api',
      url: { get: () => `http://localhost/?project=${PROJECT}`, replace: () => {} },
    });
    await persistence.start();
    expect(persistence.getState()).toMatchObject({ phase: 'failed', status: 'error' });
    await persistence.start();
    expect(persistence.getState()).toMatchObject({ phase: 'ready', status: 'saved' });
  });

  it('fails the load when the server sends an invalid document', async () => {
    const store = createEditorStore();
    const server = fakeServer();
    server.state.document = { schemaVersion: 1, pages: 'nope' };
    const persistence = createPersistence({
      store,
      fetch: server.fetch,
      baseUrl: '/api',
      url: { get: () => `http://localhost/?project=${PROJECT}`, replace: () => {} },
    });
    await persistence.start();
    expect(persistence.getState().phase).toBe('failed');
  });

  it('does not send ops made before the project is loaded', async () => {
    const store = createEditorStore();
    const server = fakeServer();
    const persistence = createPersistence({
      store,
      fetch: server.fetch,
      baseUrl: '/api',
      url: { get: () => `http://localhost/?project=${PROJECT}`, replace: () => {} },
    });
    const root = Object.values(store.getState().doc.pages)[0]?.root ?? '';
    store.getState().dispatch({ t: 'setMeta', id: root, patch: { name: 'early' } });
    const loading = persistence.start();
    expect(persistence.start()).toBe(loading);
    await loading;
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.opsRequests()).toHaveLength(0);
    expect(persistence.hasUnsavedChanges()).toBe(false);
  });
});

describe('URL and op helpers', () => {
  it('reads only a UUID ?project=', () => {
    expect(readProjectId(`http://x/?project=${PROJECT}`)).toBe(PROJECT);
    expect(readProjectId('http://x/?project=00000000-0000-0000-0000-000000000000')).toBeNull();
    expect(readProjectId('http://x/')).toBeNull();
  });

  it('sets ?project= and keeps the other query parts and the hash', () => {
    expect(withProjectId('http://x/edit?a=1&project=old#h', PROJECT)).toBe(
      `/edit?a=1&project=${PROJECT}#h`,
    );
  });

  it('pairOps reverses the inverses and rejects mismatched lengths', () => {
    const a = setText('a', 'a');
    const b = setText('b', 'b');
    expect(pairOps({ ops: [a, b], inverses: [b, a] }).inverses).toEqual([a, b]);
    expect(pairOps({ ops: [], inverses: [] })).toEqual({ ops: [], inverses: [] });
    expect(() => pairOps({ ops: [a], inverses: [] })).toThrow('1 ops but 0 inverses');
  });
});
