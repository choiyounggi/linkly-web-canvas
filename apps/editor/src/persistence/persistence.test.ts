import { applyOps, type CanvasDocument, type Op } from '@linkly/ir';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import {
  ChangeSetRequestError,
  createPersistence,
  DuplicateVersionNameError,
  joinEvents,
  MAX_BATCH_BYTES,
  MAX_BATCH_OPS,
  NEW_PROJECT_NAME,
  NOT_FOUND_NOTICE,
  pairOps,
  parseChangeSets,
  readProjectId,
  RELOAD_FAILED_NOTICE,
  REQUEST_TIMEOUT_MS,
  splitEvents,
  withProjectId,
  type BatchEvent,
  type FetchLike,
} from './persistence';

const PROJECT = '3f1c2a4e-8b7d-4c1e-9a2b-1234567890ab';
const NEW_PROJECT = '0b6e1d52-77aa-4f0e-8c3d-abcdefabcdef';
const START_VERSION = 7;

interface SentRequest {
  url: string;
  method: string;
  /** UTF-8 size of the JSON body. */
  bytes: number;
  signal: AbortSignal | null | undefined;
  body: {
    baseVersion: number;
    clientId: string;
    batchId: string;
    ops: Op[];
    inverses: Op[];
    events?: BatchEvent[];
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
  const getReplies: (Reply | 'network' | 'hang')[] = [];
  const state = { version: START_VERSION, document: smallDocument() as unknown };

  const changeSetReplies: (Reply | 'network')[] = [];

  const answer = async (request: SentRequest): Promise<Reply> => {
    if (/\/(changesets|oplog|versions)/.test(request.url)) {
      const next = changeSetReplies.shift() ?? { status: 200, body: { changeSets: [] } };
      if (next === 'network') throw new TypeError('Failed to fetch');
      return next;
    }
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
    if (next === 'hang') return new Promise<Reply>(() => {});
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
      bytes: new TextEncoder().encode(String(init?.body ?? '')).length,
      signal: init?.signal,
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
  return { fetch, requests, opsRequests, opsReplies, getReplies, changeSetReplies, state };
}

async function setup(href = `http://localhost/?project=${PROJECT}`) {
  const store = createEditorStore();
  const server = fakeServer();
  const replaced: string[] = [];
  let batches = 0;
  let edits = 0;
  const persistence = createPersistence({
    store,
    fetch: server.fetch,
    baseUrl: '/api',
    url: { get: () => href, replace: (url) => replaced.push(url) },
    clientId: 'client-1',
    newBatchId: () => `00000000-0000-4000-8000-${String(++batches).padStart(12, '0')}`,
    newEventId: () => `e${++edits}`,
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

  it('cuts at exactly 500 ops: op 501 goes alone in the second request', async () => {
    const { state, server } = await setup();
    expect(MAX_BATCH_OPS).toBe(500);
    state().dispatch(Array.from({ length: 501 }, (_, i) => setText('label', `n${i}`)));
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent.map((b) => b.ops.length)).toEqual([500, 1]);
    expect(sent.map((b) => b.inverses.length)).toEqual([500, 1]);
    expect(sent[1]?.ops).toEqual([setText('label', 'n500')]);
  });

  it('cuts a batch before its body passes 1.5 MiB, counting UTF-8 bytes', async () => {
    const { state, server } = await setup();
    expect(MAX_BATCH_BYTES).toBe(1.5 * 1024 * 1024);
    // 100 000 Hangul syllables: 100 kB as characters, 300 kB as UTF-8. With its inverse (the
    // text before) an op costs 600 kB, the first only 300 kB ('Hello' before it): 300 + 600 +
    // 600 kB fit under 1 572 864 bytes, a fourth op would not. Counting characters instead
    // of bytes would put all five in one 2.7 MB request.
    const ops = ['가', '나', '다', '라', '마'].map((c) => setText('label', c.repeat(100_000)));
    for (const op of ops) state().dispatch(op);
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests();
    expect(sent.map((r) => r.body.ops.length)).toEqual([3, 2]);
    for (const request of sent) expect(request.bytes).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(sent.flatMap((r) => r.body.ops)).toEqual(ops);
    expect(server.state.version).toBe(START_VERSION + ops.length);
  });

  it('sends an op larger than the byte limit alone, then the rest', async () => {
    const { state, server, persistence } = await setup();
    const huge = setText('label', 'x'.repeat(MAX_BATCH_BYTES + 1));
    const small = setText('label', 'small');
    state().dispatch(huge);
    state().dispatch(small);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.opsRequests().map((r) => r.body.ops)).toEqual([[huge], [small]]);
    expect(persistence.getState().status).toBe('saved');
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

  it.each([408, 429])('retries a %i with the same batch after 1 s', async (status) => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status, body: { error: 'TRY_LATER' } });
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.getState().status).toBe('offline');
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body.batchId).toBe(sent[0]?.body.batchId);
    expect(persistence.getState().status).toBe('saved');
  });

  it('gives up on a request with no answer after 15 s and retries the same batch', async () => {
    const { state, server, persistence } = await setup();
    expect(REQUEST_TIMEOUT_MS).toBe(15_000);
    server.opsReplies.push(() => new Promise<Reply>(() => {}));
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    const first = server.opsRequests()[0];
    await vi.advanceTimersByTimeAsync(14_999);
    expect(persistence.getState().status).toBe('saving');
    expect(first?.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(persistence.getState().status).toBe('offline');
    expect(first?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body.batchId).toBe(first?.body.batchId);
    expect(persistence.getState().status).toBe('saved');
  });

  it('retry() after a 422 sends the kept ops again, joined with later ones', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status: 422, body: { error: 'INVALID_OP', code: 'NODE_NOT_FOUND' } });
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.getState().status).toBe('error');
    state().dispatch(setText('label', 'y'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.opsRequests()).toHaveLength(1);

    persistence.retry();
    expect(persistence.getState().status).toBe('saving');
    await vi.advanceTimersByTimeAsync(0);
    const sent = server.opsRequests();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      baseVersion: START_VERSION,
      ops: [setText('label', 'x'), setText('label', 'y')],
      inverses: [setText('label', 'Hello'), setText('label', 'x')],
    });
    expect(sent[1]?.body.batchId).not.toBe(sent[0]?.body.batchId);
    expect(persistence.getState().status).toBe('saved');
    expect(persistence.hasUnsavedChanges()).toBe(false);
  });

  it('retry() cuts a refused oversized batch again under the byte limit', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status: 413, body: { error: 'PAYLOAD_TOO_LARGE' } });
    // Refused while the queue held one small op; by the retry a big one waits behind it.
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    state().dispatch(setText('label', 'y'.repeat(MAX_BATCH_BYTES)));
    persistence.retry();
    await vi.advanceTimersByTimeAsync(0);
    const sent = server.opsRequests().slice(1);
    expect(sent.map((r) => r.body.ops.length)).toEqual([1, 1]);
    expect(persistence.getState().status).toBe('saved');
  });

  it('ignores retry() unless the save failed', async () => {
    const { state, server, persistence } = await setup();
    persistence.retry();
    server.opsReplies.push({ status: 409, body: { error: 'VERSION_CONFLICT', currentVersion: 9 } });
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    persistence.retry();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.opsRequests()).toHaveLength(1);
    expect(persistence.getState().status).toBe('conflict');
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
      serverVersion: 7,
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

  it('fails the load when the server does not answer in 15 s', async () => {
    const store = createEditorStore();
    const server = fakeServer();
    server.getReplies.push('hang');
    const persistence = createPersistence({
      store,
      fetch: server.fetch,
      baseUrl: '/api',
      url: { get: () => `http://localhost/?project=${PROJECT}`, replace: () => {} },
    });
    void persistence.start();
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(persistence.getState().phase).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    expect(persistence.getState()).toMatchObject({ phase: 'failed', status: 'error' });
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

/** Every batch's events cover its ops exactly: counts add up, each at least 1. */
function expectEventsCover(sent: SentRequest['body'][]) {
  for (const body of sent) {
    const events = body.events ?? [];
    expect(events.every((e) => e.count >= 1)).toBe(true);
    expect(events.reduce((sum, e) => sum + e.count, 0)).toBe(body.ops.length);
  }
}

describe('edit boundaries (events)', () => {
  it('sends one event per edit, labeled, in the batch that holds its ops', async () => {
    const { state, server } = await setup();
    state().dispatch(setText('label', 'one'), { label: '글자' });
    state().dispatch([dragStep(0), dragStep(1)]);
    state().beginTransaction('끌기');
    state().dispatch(dragStep(0));
    state().dispatch(dragStep(1));
    state().commitTransaction();
    await vi.advanceTimersByTimeAsync(1000);
    state().undo();
    await vi.advanceTimersByTimeAsync(1000);
    state().redo();
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent.map((b) => b.events)).toEqual([
      [
        { id: 'e1', count: 1, label: '글자' },
        { id: 'e2', count: 2, label: 'move, move' },
        { id: 'e3', count: 2, label: '끌기' },
      ],
      [{ id: 'e4', count: 2, label: '실행 취소: 끌기' }],
      [{ id: 'e5', count: 2, label: '다시 실행: 끌기' }],
    ]);
    expectEventsCover(sent);
  });

  it('gives an edit cut by the 500-op limit the same id in both batches', async () => {
    const { state, server } = await setup();
    state().dispatch(setText('label', 'first'), { label: '처음' });
    state().dispatch(
      Array.from({ length: MAX_BATCH_OPS + 100 }, (_, i) => setText('label', `v${i}`)),
      { label: '많이' },
    );
    state().dispatch(setText('label', 'last'), { label: '끝' });
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent.map((b) => b.events)).toEqual([
      [
        { id: 'e1', count: 1, label: '처음' },
        { id: 'e2', count: MAX_BATCH_OPS - 1, label: '많이' },
      ],
      [
        { id: 'e2', count: 101, label: '많이' },
        { id: 'e3', count: 1, label: '끝' },
      ],
    ]);
    expectEventsCover(sent);
  });

  it('counts event bytes toward the batch byte limit', async () => {
    const { state, server } = await setup();
    // 1.3 MiB of text in one op, then 400 edits each with a 200-character (600-byte) label:
    // the ops alone fit in 1.5 MiB, the events do not.
    state().dispatch(setText('label', 'x'.repeat(1.3 * 1024 * 1024)), { label: '큰 글자' });
    for (let i = 0; i < 400; i++) {
      state().dispatch(setText('a1', `${i}`), { label: '가'.repeat(200) });
    }
    await vi.advanceTimersByTimeAsync(1000);
    const sent = server.opsRequests();
    expect(sent.length).toBeGreaterThan(1);
    for (const request of sent) expect(request.bytes).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expectEventsCover(sent.map((r) => r.body));
  });

  it('clips a long label to 200 characters and names an empty one by its op types', async () => {
    const { state, server } = await setup();
    state().dispatch(setText('label', 'a'), { label: 'x'.repeat(300) });
    state().dispatch(setText('label', 'b'), { label: '' });
    await vi.advanceTimersByTimeAsync(1000);
    const events = server.opsRequests()[0]?.body.events ?? [];
    expect(events[0]?.label).toBe(`${'x'.repeat(199)}…`);
    expect(events[1]?.label).toBe('setText');
  });

  it('retry() after a 422 sends the kept edits again with their ids, joined with later ones', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push({ status: 422, body: { error: 'INVALID_OP', code: 'NODE_NOT_FOUND' } });
    state().dispatch(setText('label', 'x'), { label: '하나' });
    await vi.advanceTimersByTimeAsync(1000);
    state().dispatch(setText('label', 'y'), { label: '둘' });
    persistence.retry();
    await vi.advanceTimersByTimeAsync(0);
    const sent = server.opsRequests().map((r) => r.body);
    expect(sent[1]?.events).toEqual([
      { id: 'e1', count: 1, label: '하나' },
      { id: 'e2', count: 1, label: '둘' },
    ]);
    expectEventsCover(sent);
  });
});

describe('flush', () => {
  it('sends queued edits at once, without the 1 s debounce, and resolves true once saved', async () => {
    const { state, server, persistence } = await setup();
    state().dispatch(setText('label', 'x'));
    state().dispatch(setText('label', 'y'));
    const flushed = persistence.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.opsRequests().map((r) => r.body.ops)).toEqual([
      [setText('label', 'x'), setText('label', 'y')],
    ]);
    expect(await flushed).toBe(true);
    expect(persistence.hasUnsavedChanges()).toBe(false);
    // The debounce timer it skipped sends nothing more later.
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.opsRequests()).toHaveLength(1);
  });

  it('waits for a batch already on the way and then the edits queued behind it', async () => {
    const { state, server, persistence } = await setup();
    let release!: () => void;
    server.opsReplies.push(
      () =>
        new Promise((done) => {
          release = () => done({ status: 200, body: { version: START_VERSION + 1 } });
        }),
    );
    state().dispatch(setText('label', 'x'));
    await vi.advanceTimersByTimeAsync(1000);
    state().dispatch(setText('label', 'y'));
    let result: boolean | null = null;
    void persistence.flush().then((saved) => {
      result = saved;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBeNull();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.opsRequests().map((r) => r.body.ops)).toEqual([
      [setText('label', 'x')],
      [setText('label', 'y')],
    ]);
    expect(result).toBe(true);
  });

  it('resolves true at once with nothing unsaved', async () => {
    const { server, persistence } = await setup();
    expect(await persistence.flush()).toBe(true);
    expect(server.opsRequests()).toHaveLength(0);
  });

  it.each([
    ['refused (error)', { status: 422, body: { error: 'INVALID_OP', code: 'NODE_NOT_FOUND' } }],
    ['a conflict', { status: 409, body: { error: 'VERSION_CONFLICT', currentVersion: 99 } }],
    ['offline (5xx)', { status: 503, body: {} }],
  ])('resolves false when the save is %s', async (_label, reply) => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push(reply);
    state().dispatch(setText('label', 'x'));
    expect(await persistence.flush()).toBe(false);
    expect(persistence.hasUnsavedChanges()).toBe(true);
  });

  it('resolves false when disposed while waiting', async () => {
    const { state, server, persistence } = await setup();
    server.opsReplies.push(() => new Promise(() => {}));
    state().dispatch(setText('label', 'x'));
    const flushed = persistence.flush();
    persistence.dispose();
    expect(await flushed).toBe(false);
  });
});

describe('splitEvents and joinEvents', () => {
  const a: BatchEvent = { id: 'a', count: 2, label: 'A' };
  const b: BatchEvent = { id: 'b', count: 3, label: 'B' };

  it('splits at an edit boundary and inside an edit, keeping the id on both sides', () => {
    expect(splitEvents([a, b], 2)).toEqual([[a], [b]]);
    expect(splitEvents([a, b], 4)).toEqual([[a, { ...b, count: 2 }], [{ ...b, count: 1 }]]);
    expect(splitEvents([a, b], 5)).toEqual([[a, b], []]);
  });

  it('takes nothing for size 0 or no events', () => {
    expect(splitEvents([a], 0)).toEqual([[], [a]]);
    expect(splitEvents([], 3)).toEqual([[], []]);
    expect(joinEvents([], [])).toEqual([]);
  });

  it('joins an edit cut between the two lists back into one', () => {
    const [front, back] = splitEvents([a, b], 3);
    expect(joinEvents(front, back)).toEqual([a, b]);
    expect(joinEvents([a], [b])).toEqual([a, b]);
  });
});

describe('change set requests', () => {
  const set = {
    id: '1',
    name: '스타일',
    kind: 'edit',
    firstSeq: 1,
    lastSeq: 2,
    opCount: 2,
    startedAt: 1,
    endedAt: 2,
    closed: false,
    impact: { nodes: ['a'], components: [], tokens: [], packs: [] },
  };

  it('lists and closes through the project URL', async () => {
    const { server, persistence } = await setup();
    server.changeSetReplies.push(
      { status: 200, body: { changeSets: [set] } },
      { status: 200, body: { closedAfter: 2 } },
      { status: 200, body: { closedAfter: null } },
    );
    expect(await persistence.listChangeSets()).toEqual([set]);
    expect(await persistence.closeChangeSet()).toBe(2);
    expect(await persistence.closeChangeSet()).toBeNull();
    expect(
      server.requests
        .filter((r) => r.url.includes('changesets'))
        .map((r) => `${r.method} ${r.url}`),
    ).toEqual([
      `GET /api/projects/${PROJECT}/changesets`,
      `POST /api/projects/${PROJECT}/changesets/close`,
      `POST /api/projects/${PROJECT}/changesets/close`,
    ]);
  });

  it('fails with the HTTP status, a network error, or a wrong answer', async () => {
    const { server, persistence } = await setup();
    server.changeSetReplies.push(
      { status: 500, body: { error: 'INTERNAL_ERROR' } },
      'network',
      { status: 200, body: { changeSets: [{ ...set, kind: 'other' }] } },
      { status: 200, body: { closedAfter: 'x' } },
      // No closedAfter at all is not "nothing closed" (null): it is a wrong answer.
      { status: 200, body: {} },
    );
    const reasons: string[] = [];
    for (const call of [
      persistence.listChangeSets,
      persistence.listChangeSets,
      persistence.listChangeSets,
      persistence.closeChangeSet,
      persistence.closeChangeSet,
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ChangeSetRequestError);
      reasons.push((error as ChangeSetRequestError).reason);
    }
    expect(reasons).toEqual(['500', '네트워크 오류', '잘못된 응답', '잘못된 응답', '잘못된 응답']);
  });

  it('reads the op log from a seq, and says why when it cannot', async () => {
    const { server, persistence } = await setup();
    const row = { seq: 3, op: setText('label', 'b'), inverse: setText('label', 'a') };
    server.changeSetReplies.push(
      { status: 200, body: { headSeq: 3, entries: [row] } },
      { status: 200, body: { headSeq: 3, entries: [] } },
      { status: 413, body: { error: 'OPLOG_TOO_LONG', count: 5001 } },
      { status: 500, body: { error: 'INTERNAL_ERROR' } },
      'network',
      { status: 200, body: { headSeq: 3, entries: [{ ...row, inverse: null }] } },
      { status: 200, body: { entries: [] } },
    );
    expect(await persistence.listOps(3)).toEqual({ headSeq: 3, entries: [row] });
    expect(server.requests.at(-1)?.url).toBe(`/api/projects/${PROJECT}/oplog?from=3`);
    expect(await persistence.listOps(4)).toEqual({ headSeq: 3, entries: [] });
    const reasons: string[] = [];
    for (let i = 0; i < 5; i++) {
      const error = await persistence.listOps(1).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ChangeSetRequestError);
      reasons.push((error as ChangeSetRequestError).reason);
    }
    expect(reasons).toEqual([
      '이 묶음 뒤의 기록이 너무 깁니다: op 5001개',
      '500',
      '네트워크 오류',
      '잘못된 응답',
      '잘못된 응답',
    ]);
  });

  it('makes, lists and reads versions; a name in use has its own error', async () => {
    const { server, persistence } = await setup();
    const version = { id: 'v-1', name: 'v1', seq: 7, createdAt: 5 };
    server.changeSetReplies.push(
      { status: 201, body: version },
      { status: 409, body: { error: 'DUPLICATE_VERSION_NAME' } },
      { status: 200, body: { versions: [version] } },
      { status: 200, body: { versions: [] } },
      { status: 200, body: { ...version, doc: smallDocument() } },
    );
    expect(await persistence.createVersion('v1')).toEqual(version);
    expect(server.requests.at(-1)).toMatchObject({
      url: `/api/projects/${PROJECT}/versions`,
      method: 'POST',
      body: { name: 'v1' },
    });
    await expect(persistence.createVersion('v1')).rejects.toBeInstanceOf(DuplicateVersionNameError);
    expect(await persistence.listVersions()).toEqual([version]);
    expect(await persistence.listVersions()).toEqual([]);
    expect(await persistence.getVersionDoc('v-1')).toEqual(smallDocument());
    expect(server.requests.at(-1)?.url).toBe(`/api/projects/${PROJECT}/versions/v-1`);
  });

  it('says why a version request failed', async () => {
    const { server, persistence } = await setup();
    server.changeSetReplies.push(
      { status: 500 },
      { status: 201, body: { id: 'v-1' } },
      'network',
      { status: 200, body: {} },
      { status: 200, body: { versions: [{ id: 1 }] } },
      { status: 404, body: { error: 'VERSION_NOT_FOUND' } },
      { status: 200, body: { doc: { nodes: 1 } } },
    );
    const { createVersion, listVersions, getVersionDoc } = persistence;
    const reasons: string[] = [];
    for (const call of [
      () => createVersion('a'),
      () => createVersion('a'),
      listVersions,
      listVersions,
      listVersions,
      () => getVersionDoc('v'),
      () => getVersionDoc('v'),
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ChangeSetRequestError);
      expect(error).not.toBeInstanceOf(DuplicateVersionNameError);
      reasons.push((error as ChangeSetRequestError).reason);
    }
    const bad = '잘못된 응답';
    expect(reasons).toEqual(['500', bad, '네트워크 오류', bad, bad, '404', bad]);
  });

  it('refuses a version list whose createdAt is not a number', async () => {
    const { server, persistence } = await setup();
    const version = { id: 'v', name: 'n', seq: 1 };
    server.changeSetReplies.push(
      { status: 200, body: { versions: [{ ...version, createdAt: 'nope' }] } },
      { status: 200, body: { versions: [{ ...version, createdAt: 0 }] } },
    );
    const error = await persistence.listVersions().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChangeSetRequestError);
    expect((error as ChangeSetRequestError).reason).toBe('잘못된 응답');
    expect(await persistence.listVersions()).toEqual([{ ...version, createdAt: 0 }]);
  });

  it('parseChangeSets accepts an empty list and refuses other shapes', () => {
    expect(parseChangeSets({ changeSets: [] })).toEqual([]);
    expect(parseChangeSets(null)).toBeNull();
    expect(parseChangeSets({ changeSets: {} })).toBeNull();
    expect(parseChangeSets({ changeSets: [{ ...set, impact: { nodes: [1] } }] })).toBeNull();
    expect(parseChangeSets({ changeSets: [{ ...set, opCount: '2' }] })).toBeNull();
  });
});
