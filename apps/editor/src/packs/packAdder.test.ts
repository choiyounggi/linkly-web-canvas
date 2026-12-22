import { createEmptyDocument, type Op, type PackRef } from '@linkly/ir';
import type { ComponentManifest, ComponentPack, PropSpec } from '@linkly/registry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import type { PackFetch } from '../canvas/packFiles';
import { createEditorStore, type EditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import {
  BUILD_TIMEOUT_MS,
  BUILD_TIMEOUT_TEXT,
  buildFailedText,
  createPackAdder,
  getPackAdder,
  listFailedText,
  packRowStatus,
  pinFailedText,
  POLL_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  requestFailedText,
  type PackAddFetch,
  type PackAdder,
  type PackFetchResponse,
} from './packAdder';

const REF: PackRef = { version: '7.3.11', adapter: '0.1.0', sha256: 'a'.repeat(64) };
const JOB = 'mui@7.3.11+0.1.0';
const STATUS_URL = `/api/packs/builds/${encodeURIComponent(JOB)}`;

const answer = (status: number, body: unknown): PackFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/**
 * POST answers with `post`; each GET of the build takes the next of `polls`
 * (the last one repeats). Every call is recorded.
 */
function fakeServer(post: () => PackFetchResponse | Promise<never>, polls: PackFetchResponse[]) {
  const calls: Call[] = [];
  let next = 0;
  const fetch: PackAddFetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    if (method === 'POST') return post();
    if (url === STATUS_URL) {
      const reply = polls[Math.min(next, polls.length - 1)]!;
      next += 1;
      return reply;
    }
    return answer(404, { error: 'NOT_FOUND' });
  };
  return { fetch, calls, polls: () => calls.filter((call) => call.method === 'GET') };
}

const queued = () => answer(202, { jobId: JOB, state: 'queued' });
const running = () => answer(200, { state: 'running', log: '' });
const succeeded = (ref: PackRef = REF) => answer(200, { state: 'succeeded', ref, log: '' });

describe('createPackAdder', () => {
  let editor: EditorStore;
  let adder: PackAdder | undefined;
  let ops: Op[][];

  beforeEach(() => {
    vi.useFakeTimers();
    editor = createEditorStore({ doc: smallDocument() });
    ops = [];
    editor.getState().subscribeOps((event) => {
      if (event.source === 'dispatch') ops.push(event.ops);
    });
  });

  afterEach(() => {
    adder?.dispose();
    adder = undefined;
    vi.useRealTimers();
  });

  const make = (fetch: PackAddFetch) => {
    adder = createPackAdder({ editor, fetch });
    return adder;
  };

  it('queued → polled once a second → succeeded: one undoable setPack op, nothing building', async () => {
    const server = fakeServer(queued, [running(), running(), succeeded()]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(0);
    expect(server.calls[0]).toEqual({
      url: '/api/packs/builds',
      method: 'POST',
      body: { adapter: 'mui' },
    });
    expect(adder!.store.getState().building).toEqual({ mui: true });
    expect(
      packRowStatus('mui', editor.getState().doc.packs, adder!.store.getState().building),
    ).toBe('building');

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    expect(server.polls()).toHaveLength(2);
    expect(ops).toEqual([]);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await added;
    expect(server.polls().map((call) => call.url)).toEqual([STATUS_URL, STATUS_URL, STATUS_URL]);
    expect(ops).toEqual([[{ t: 'setPack', id: 'mui', ref: REF }]]);
    expect(editor.getState().doc.packs).toEqual({ mui: REF });
    expect(adder!.store.getState()).toMatchObject({ building: {}, errors: {} });
    expect(editor.getState().undoStack.at(-1)?.label).toBe('팩 추가: mui');

    // Undo takes the pack out again: the row goes back to 추가.
    expect(editor.getState().undo().ok).toBe(true);
    expect(editor.getState().doc.packs).toBeUndefined();
    expect(packRowStatus('mui', editor.getState().doc.packs, {})).toBe('idle');
  });

  it('pins a cached build (200 succeeded) right away, without polling', async () => {
    const server = fakeServer(
      () => answer(200, { state: 'succeeded', ref: REF, cached: true }),
      [],
    );
    await make(server.fetch).add('mui');
    expect(server.polls()).toEqual([]);
    expect(ops).toEqual([[{ t: 'setPack', id: 'mui', ref: REF }]]);
  });

  it('a failed build shows "<code> — <message>" on the row, pins nothing, and can be tried again', async () => {
    const failed = answer(200, {
      state: 'failed',
      error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
      log: 'npm error 404',
    });
    const server = fakeServer(queued, [running(), failed]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    await added;
    expect(ops).toEqual([]);
    expect(adder!.store.getState().errors).toEqual({
      mui: '팩을 만들지 못했습니다: INSTALL_FAILED — npm install exited with code 1',
    });
    expect(adder!.store.getState().building).toEqual({});

    // Trying again clears the error while it runs.
    const again = adder!.add('mui');
    expect(adder!.store.getState().errors).toEqual({});
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await again;
    expect(adder!.store.getState().errors['mui']).toBe(
      buildFailedText('INSTALL_FAILED', 'npm install exited with code 1'),
    );
  });

  it('gives up after 10 minutes of a build that never ends', async () => {
    const server = fakeServer(queued, [running()]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(BUILD_TIMEOUT_MS - POLL_INTERVAL_MS);
    expect(adder!.store.getState().building).toEqual({ mui: true });
    expect(adder!.store.getState().errors).toEqual({});

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await added;
    expect(adder!.store.getState().errors).toEqual({ mui: BUILD_TIMEOUT_TEXT });
    expect(BUILD_TIMEOUT_TEXT).toBe('빌드가 10분 안에 끝나지 않았습니다');
    expect(server.polls()).toHaveLength(BUILD_TIMEOUT_MS / POLL_INTERVAL_MS - 1);
    expect(ops).toEqual([]);
    // No timer is left running.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits 10 minutes, polling once a second: still building at 9:59, given up at 10:00', async () => {
    // Literal values: a test that reads the constants would pass whatever they are.
    expect(BUILD_TIMEOUT_MS).toBe(600_000);
    expect(POLL_INTERVAL_MS).toBe(1_000);
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
    const server = fakeServer(queued, [running()]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(599_000);
    expect(adder!.store.getState().building).toEqual({ mui: true });
    expect(adder!.store.getState().errors).toEqual({});
    expect(server.polls()).toHaveLength(599);

    await vi.advanceTimersByTimeAsync(1_000);
    await added;
    expect(adder!.store.getState()).toMatchObject({
      building: {},
      errors: { mui: '빌드가 10분 안에 끝나지 않았습니다' },
    });
  });

  it('a POST with no answer in 30 s fails the row with 응답 없음; it can be tried again', async () => {
    let calls = 0;
    const signals: AbortSignal[] = [];
    const added = make(async (_url, init) => {
      calls += 1;
      if (init?.signal) signals.push(init.signal);
      return new Promise<never>(() => {});
    }).add('mui');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(adder!.store.getState().building).toEqual({ mui: true });

    await vi.advanceTimersByTimeAsync(1);
    await added;
    expect(adder!.store.getState().errors).toEqual({
      mui: '팩 빌드 요청이 실패했습니다(응답 없음)',
    });
    expect(
      packRowStatus('mui', editor.getState().doc.packs, adder!.store.getState().building),
    ).toBe('idle');
    expect(signals[0]?.aborted).toBe(true);
    expect(ops).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    const again = adder!.add('mui');
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    await again;
    expect(adder!.store.getState().errors['mui']).toBe(requestFailedText('timeout'));
  });

  it('a poll with no answer in 30 s fails the row with 응답 없음', async () => {
    const fetch: PackAddFetch = async (_url, init) =>
      init?.method === 'POST' ? queued() : new Promise<never>(() => {});
    const added = make(fetch).add('mui');
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 30_000);
    await added;
    expect(adder!.store.getState().errors).toEqual({
      mui: '팩 빌드 요청이 실패했습니다(응답 없음)',
    });
    expect(ops).toEqual([]);
  });

  it('loading another document aborts the request in flight: no error, no op', async () => {
    const signals: AbortSignal[] = [];
    const added = make(async (_url, init) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<never>(() => {});
    }).add('mui');
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    editor.getState().loadDocument(createEmptyDocument());
    expect(signals[0]!.aborted).toBe(true);
    await added;
    expect(adder!.store.getState()).toMatchObject({ building: {}, errors: {} });
    expect(ops).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pins nothing when another document was loaded before the build succeeded', async () => {
    const server = fakeServer(queued, [running(), succeeded()]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(server.polls()).toHaveLength(1);

    editor.getState().loadDocument(createEmptyDocument());
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    await added;
    expect(ops).toEqual([]);
    expect(editor.getState().doc.packs).toBeUndefined();
    expect(editor.getState().undoStack).toEqual([]);
    expect(adder!.store.getState()).toMatchObject({ building: {}, errors: {} });
    // It stopped polling when the document changed.
    expect(server.polls()).toHaveLength(1);
  });

  it('pins nothing when the document changed while a cached answer was on its way', async () => {
    let release: (reply: PackFetchResponse) => void = () => {};
    const pending = new Promise<PackFetchResponse>((resolve) => {
      release = resolve;
    });
    const added = make(async () => pending).add('mui');
    editor.getState().loadDocument(smallDocument());
    release(answer(200, { state: 'succeeded', ref: REF, cached: true }));
    await added;
    expect(ops).toEqual([]);
    expect(editor.getState().doc.packs).toBeUndefined();
  });

  it('503 PACK_BUILDS_DISABLED: the panel-wide notice, no row error, no op', async () => {
    const server = fakeServer(() => answer(503, { error: 'PACK_BUILDS_DISABLED' }), []);
    await make(server.fetch).add('mui');
    expect(adder!.store.getState()).toMatchObject({
      buildsDisabled: true,
      errors: {},
      building: {},
    });
    expect(ops).toEqual([]);
    expect(server.polls()).toEqual([]);
  });

  it.each([
    ['another HTTP error', () => answer(500, { error: 'INTERNAL_ERROR' }), requestFailedText(500)],
    ['a 503 without the disabled code', () => answer(503, {}), requestFailedText(503)],
    [
      'a network error',
      () => Promise.reject(new TypeError('Failed to fetch')),
      '팩 빌드 요청이 실패했습니다(네트워크 오류)',
    ],
    ['a 202 without a job id', () => answer(202, { state: 'queued' }), requestFailedText(202)],
  ])('%s on POST is a row error and pins nothing', async (_label, post, text) => {
    const server = fakeServer(post, []);
    await make(server.fetch).add('mui');
    expect(adder!.store.getState().errors).toEqual({ mui: text });
    expect(adder!.store.getState().buildsDisabled).toBe(false);
    expect(ops).toEqual([]);
  });

  it('a poll that fails (404 BUILD_NOT_FOUND) ends the build with a row error', async () => {
    const server = fakeServer(queued, [answer(404, { error: 'BUILD_NOT_FOUND' })]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await added;
    expect(adder!.store.getState().errors).toEqual({ mui: requestFailedText(404) });
    expect(ops).toEqual([]);
  });

  it('does nothing for a pack already pinned, even at another version', async () => {
    editor.getState().dispatch({
      t: 'setPack',
      id: 'mui',
      ref: { ...REF, version: '6.0.0' },
    });
    ops = [];
    const server = fakeServer(queued, [succeeded()]);
    await make(server.fetch).add('mui');
    expect(server.calls).toEqual([]);
    expect(ops).toEqual([]);
    expect(packRowStatus('mui', editor.getState().doc.packs, {})).toBe('added');
    expect(editor.getState().doc.packs?.['mui']?.version).toBe('6.0.0');
  });

  it('does not start a second build of a pack that is building', async () => {
    const server = fakeServer(queued, [running(), succeeded()]);
    const first = make(server.fetch).add('mui');
    await adder!.add('mui');
    expect(server.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    await first;
    expect(ops).toHaveLength(1);
  });

  it('shows why the op was refused when the server sends a bad ref', async () => {
    const server = fakeServer(() => answer(200, { state: 'succeeded', ref: { version: '1' } }), []);
    await make(server.fetch).add('mui');
    expect(ops).toEqual([]);
    expect(adder!.store.getState().errors['mui']).toMatch(/^팩을 고정하지 못했습니다: /);
    expect(pinFailedText('x')).toBe('팩을 고정하지 못했습니다: x');
  });

  it('waits for an open drag to end, so the op is its own undo step', async () => {
    const server = fakeServer(
      () => answer(200, { state: 'succeeded', ref: REF, cached: true }),
      [],
    );
    expect(editor.getState().beginTransaction('move').ok).toBe(true);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(0);
    expect(ops).toEqual([]);

    expect(editor.getState().commitTransaction().ok).toBe(true);
    await added;
    expect(ops).toEqual([[{ t: 'setPack', id: 'mui', ref: REF }]]);
    expect(editor.getState().undoStack.map((entry) => entry.label)).toEqual(['팩 추가: mui']);
  });

  it('dispose stops a build without pinning', async () => {
    const server = fakeServer(queued, [running(), succeeded()]);
    const added = make(server.fetch).add('mui');
    await vi.advanceTimersByTimeAsync(0);
    adder!.dispose();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    await added;
    expect(ops).toEqual([]);
    expect(server.polls()).toEqual([]);
  });

  describe('loadAdapters', () => {
    const MUI_ROW = {
      id: 'mui',
      adapterVersion: '0.1.0',
      version: '7.3.11',
      components: 10,
      label: 'MUI',
    };

    it('keeps the server rows', async () => {
      const list = make(async () => answer(200, { adapters: [MUI_ROW] }));
      await list.loadAdapters();
      expect(list.store.getState().list).toEqual({
        status: 'ready',
        adapters: [MUI_ROW],
        message: null,
      });
    });

    it('an empty list is ready with no rows', async () => {
      const list = make(async () => answer(200, { adapters: [] }));
      await list.loadAdapters();
      expect(list.store.getState().list).toEqual({ status: 'ready', adapters: [], message: null });
    });

    it.each([
      ['a 500', async () => answer(500, {}), listFailedText(500)],
      [
        'a malformed row',
        async () => answer(200, { adapters: [{ id: 'mui' }] }),
        listFailedText(200),
      ],
      ['a network error', () => Promise.reject(new TypeError('x')), listFailedText(null)],
    ])('%s fails the list', async (_label, fetch, message) => {
      const list = make(fetch as PackAddFetch);
      await list.loadAdapters();
      expect(list.store.getState().list).toEqual({ status: 'failed', adapters: [], message });
    });
  });
});

describe('upgrading a pinned pack (T4.8)', () => {
  const OLD: PackRef = { version: '7.3.10', adapter: '0.1.0', sha256: 'c'.repeat(64) };
  const manifest = (name: string, props: Record<string, PropSpec>): ComponentManifest => ({
    name,
    category: '기본',
    importPath: '@mui/material',
    props,
    style: { target: 'sx' },
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  });
  const packOf = (version: string, manifests: ComponentManifest[]): ComponentPack<null> => ({
    id: 'mui',
    version,
    components: manifests.map((m) => ({ component: null, manifest: m })),
    dependencies: {},
  });
  const BEFORE = packOf('7.3.10', [
    manifest('Button', { label: { type: 'text' } }),
    manifest('Chip', {}),
  ]);
  const AFTER = packOf('7.3.11', [manifest('Button', {}), manifest('Chip', {})]);
  const ROW = {
    id: 'mui',
    adapterVersion: '0.1.0',
    version: '7.3.11',
    components: 2,
    label: 'MUI',
  };

  let editor: EditorStore;
  let canvas: CanvasStore;
  let adder: PackAdder;
  let packJson: { ok: boolean; status: number; body: string };
  let post: ReturnType<typeof vi.fn<() => Promise<PackFetchResponse>>>;
  let packFetch: ReturnType<typeof vi.fn<PackFetch>>;

  beforeEach(async () => {
    const doc = smallDocument();
    doc.packs = { mui: OLD };
    doc.nodes.button = {
      id: 'button',
      kind: 'instance',
      component: { source: 'pack', pack: 'mui', name: 'Button' },
      props: { label: '확인' },
      layout: { mode: 'none' },
      style: {},
      children: [],
    };
    doc.nodes.root = { ...doc.nodes.root!, children: [...doc.nodes.root!.children, 'button'] };
    editor = createEditorStore({ doc });
    canvas = createCanvasStore();
    canvas.setState({ loadedPackData: [BEFORE] });
    packJson = { ok: true, status: 200, body: JSON.stringify(AFTER) };
    post = vi.fn(async () => answer(200, { state: 'succeeded', ref: REF, log: '' }));
    const fetch: PackAddFetch = async (url, init) => {
      if (url === '/api/packs/adapters') return answer(200, { adapters: [ROW] });
      if (init?.method === 'POST') return post();
      return answer(404, {});
    };
    packFetch = vi.fn<PackFetch>(async () => ({
      ok: packJson.ok,
      status: packJson.status,
      text: async () => packJson.body,
    }));
    adder = createPackAdder({ editor, fetch, canvasStore: canvas, packFetch });
    await adder.loadAdapters();
  });

  afterEach(() => adder.dispose());

  it('builds the listed version, fetches its pack.json and opens the dialog with the plan', async () => {
    expect(packRowStatus('mui', editor.getState().doc.packs, {}, ROW)).toBe('upgrade');
    await adder.upgrade('mui');
    expect(post).toHaveBeenCalledTimes(1);
    const open = adder.store.getState().upgrade;
    expect(open).toMatchObject({ busy: false, failure: null });
    expect(open?.plan).toMatchObject({
      id: 'mui',
      label: 'MUI',
      from: '7.3.10',
      to: '7.3.11',
      ref: REF,
    });
    expect(open?.plan.diff.removedProps).toEqual([
      { component: 'Button', prop: 'label', type: 'text' },
    ]);
    // Nothing pinned until 업그레이드.
    expect(editor.getState().doc.packs).toEqual({ mui: OLD });
  });

  it('업그레이드 pins with the cleanup in one undo step labelled 팩 업그레이드, and closes the dialog', async () => {
    await adder.upgrade('mui');
    await adder.confirmUpgrade();
    const state = editor.getState();
    expect(adder.store.getState().upgrade).toBeNull();
    expect(state.doc.packs).toEqual({ mui: REF });
    expect(state.doc.nodes.button?.props).toEqual({});
    expect(state.undoStack.map((entry) => entry.label)).toEqual([
      '팩 업그레이드: mui 7.3.10 → 7.3.11',
    ]);
  });

  it('a pack.json that does not come is shown under the row, and no dialog opens', async () => {
    packJson = { ok: false, status: 404, body: '' };
    await adder.upgrade('mui');
    expect(adder.store.getState().upgrade).toBeNull();
    expect(adder.store.getState().errors).toEqual({ mui: '팩 파일을 가져오지 못했습니다(404)' });
    expect(adder.store.getState().building).toEqual({});
  });

  it('does nothing while the pinned version has no loaded data, or for a row that is not an upgrade', async () => {
    canvas.setState({ loadedPackData: [] });
    await adder.upgrade('mui');
    canvas.setState({ loadedPackData: [BEFORE] });
    await adder.upgrade('nope');
    expect(post).not.toHaveBeenCalled();
    expect(adder.store.getState().upgrade).toBeNull();
  });

  it('builds and fetches nothing for a pack already pinned at the listed version (추가됨)', async () => {
    expect(editor.getState().dispatch({ t: 'setPack', id: 'mui', ref: REF }).ok).toBe(true);
    canvas.setState({ loadedPackData: [AFTER] });
    expect(packRowStatus('mui', editor.getState().doc.packs, {}, ROW)).toBe('added');
    await adder.upgrade('mui');
    expect(post).not.toHaveBeenCalled();
    expect(packFetch).not.toHaveBeenCalled();
    expect(adder.store.getState().upgrade).toBeNull();
  });

  it('업그레이드 refused while a node uses a removed component keeps the dialog with the reason; 취소 closes it', async () => {
    packJson = {
      ok: true,
      status: 200,
      body: JSON.stringify(packOf('7.3.11', [manifest('Chip', {})])),
    };
    await adder.upgrade('mui');
    await adder.confirmUpgrade();
    expect(adder.store.getState().upgrade?.failure).toBe(
      '새 버전에 없는 컴포넌트를 쓰는 노드가 1개 있습니다. 먼저 지우거나 바꾸세요',
    );
    expect(editor.getState().doc.packs).toEqual({ mui: OLD });
    adder.cancelUpgrade();
    expect(adder.store.getState().upgrade).toBeNull();
  });

  it('another document loaded closes the dialog', async () => {
    await adder.upgrade('mui');
    expect(adder.store.getState().upgrade).not.toBeNull();
    editor.getState().loadDocument(createEmptyDocument());
    expect(adder.store.getState().upgrade).toBeNull();
  });
});

describe('getPackAdder', () => {
  it('makes one adder per editor store', () => {
    const fetch: PackAddFetch = async () => answer(200, {});
    const editor = createEditorStore();
    const first = getPackAdder(editor, { fetch });
    expect(getPackAdder(editor)).toBe(first);
    const other = getPackAdder(createEditorStore(), { fetch });
    expect(other).not.toBe(first);
    first.dispose();
    other.dispose();
  });
});
