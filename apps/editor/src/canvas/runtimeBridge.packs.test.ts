import {
  message,
  type PackFailure,
  type RuntimeMessageBody,
} from '@linkly/canvas-runtime/protocol';
import type { PackRef } from '@linkly/ir';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { PackAlerts } from '../palette/PackAlerts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodePanel } from '../codeview/CodePanel';
import type { CodegenClient } from '../codeview/codegenClient';
import { createEditorStore, EditorStoreProvider, type EditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import {
  canvasStore as globalCanvasStore,
  createCanvasStore,
  packDataLoading,
  type CanvasStore,
} from './canvasStore';
import { STOPPED_PACK_REASON, type PackFetch } from './packFiles';
import { createRuntimeBridge, type RuntimeBridge } from './runtimeBridge';

const NONCE = 'nonce-1';
const UI_KIT_ENTRY = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug' as const, height: 'hug' as const },
  canHaveChildren: false,
  props: {},
};
const ALPHA_ENTRY = { ...UI_KIT_ENTRY, pack: 'alpha', name: 'AlphaCard', category: '알파' };

const ALPHA: PackRef = { version: '1.0.0', adapter: '1.0.0', sha256: 'a'.repeat(64) };
const BETA: PackRef = {
  version: '2.1.0',
  adapter: '1.0.0',
  sha256: 'b'.repeat(64),
  cssSha256: 'c'.repeat(64),
};
const alphaData = { id: 'alpha', version: '1.0.0', components: [], dependencies: {} };
const betaData = { id: 'beta', version: '2.1.0', components: [], dependencies: {} };

/** What the fake server holds, by URL. */
const FILES: Record<string, string> = {
  '/api/packs/alpha/1.0.0/1.0.0/pack.js': 'alpha code',
  '/api/packs/alpha/1.0.0/1.0.0/pack.json': JSON.stringify(alphaData),
  '/api/packs/beta/2.1.0/1.0.0/pack.js': 'beta code',
  '/api/packs/beta/2.1.0/1.0.0/pack.css': '.b {}',
  '/api/packs/beta/2.1.0/1.0.0/pack.json': JSON.stringify(betaData),
};

let iframe: HTMLIFrameElement;
let store: EditorStore;
let canvas: CanvasStore;
let bridge: RuntimeBridge | null;
let posted: { type: string; [key: string]: unknown }[];
let fetchPack: ReturnType<typeof vi.fn<PackFetch>>;

beforeEach(() => {
  iframe = document.createElement('iframe');
  document.body.append(iframe);
  posted = [];
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((data: unknown) => {
    posted.push(data as (typeof posted)[number]);
  });
  fetchPack = vi.fn<PackFetch>(async (url) => {
    const body = Object.hasOwn(FILES, url) ? FILES[url] : undefined;
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      text: async () => body ?? '',
    };
  });
  store = createEditorStore({ doc: smallDocument() });
  canvas = createCanvasStore();
  bridge = createRuntimeBridge({ iframe, nonce: NONCE, store, canvasStore: canvas, fetchPack });
});

afterEach(() => {
  bridge?.dispose();
  bridge = null;
  iframe.remove();
});

const send = (body: RuntimeMessageBody) => {
  const event = new MessageEvent('message', { data: { ...message(body), nonce: NONCE } });
  Object.defineProperty(event, 'origin', { value: 'null' });
  Object.defineProperty(event, 'source', { value: iframe.contentWindow });
  window.dispatchEvent(event);
};
const ready = () => send({ type: 'ready', palette: [UI_KIT_ENTRY] });
const loadPacksSent = () => posted.filter((m) => m.type === 'loadPacks');
const pin = (id: string, ref: PackRef | null) =>
  expect(store.getState().dispatch({ t: 'setPack', id, ref }).ok).toBe(true);
/** Lets the fetches (promises) finish. */
const settle = () =>
  vi.waitFor(() => expect(fetchPack.mock.settledResults.length).toBe(fetchPack.mock.calls.length));
const flush = async () => {
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('pack loading through the bridge', () => {
  it('fetches nothing and sends no loadPacks for a document without packs', async () => {
    ready();
    await flush();
    expect(fetchPack).not.toHaveBeenCalled();
    expect(loadPacksSent()).toEqual([]);
    expect(canvas.getState().packs).toEqual({});
  });

  it('follows a past version’s document and packs, and the edited ones again on the way back', async () => {
    ready();
    pin('alpha', ALPHA);
    await flush();
    const version = { ...smallDocument(), packs: { beta: BETA } };
    store.getState().enterVersion({ id: 'v', name: 'v1', seq: 1 }, version);
    await flush();
    const loads = () => posted.filter((m) => m.type === 'load').map((m) => m['doc']);
    const packIds = () =>
      loadPacksSent().map((m) => (m['packs'] as { id: string }[]).map(({ id }) => id));
    expect(loads().at(-1)).toEqual(version);
    expect(packIds()).toEqual([['alpha'], ['beta']]);

    store.getState().exitVersion();
    await flush();
    expect(loads().at(-1)).toEqual(store.getState().doc);
    expect(packIds()).toEqual([['alpha'], ['beta'], ['alpha']]);
    expect(Object.keys(canvas.getState().packs)).toEqual(['alpha']);
  });

  it('fetches every pinned pack (CSS only when pinned) and sends the set in one loadPacks', async () => {
    ready();
    pin('alpha', ALPHA);
    pin('beta', BETA);
    await flush();
    const urls = fetchPack.mock.calls.map(([url]) => url).sort();
    expect(urls).toEqual(Object.keys(FILES).sort());
    const last = loadPacksSent().at(-1);
    expect(last?.['packs']).toEqual([
      { id: 'alpha', ref: ALPHA, code: 'alpha code', data: alphaData },
      { id: 'beta', ref: BETA, code: 'beta code', css: '.b {}', data: betaData },
    ]);
    expect(canvas.getState().packs).toEqual({
      alpha: { state: 'loading' },
      beta: { state: 'loading' },
    });
  });

  it('keeps the runtime palette, pack states and loaded data from packsLoaded', async () => {
    ready();
    pin('alpha', ALPHA);
    pin('beta', BETA);
    await flush();
    send({
      type: 'packsLoaded',
      loaded: ['alpha'],
      failed: [{ id: 'beta', code: 'HASH_MISMATCH', message: 'pack.js has sha256 …' }],
      palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
    });
    expect(canvas.getState()).toMatchObject({
      palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
      packs: {
        alpha: { state: 'loaded' },
        beta: { state: 'failed', message: '파일이 고정된 해시와 다릅니다' },
      },
      loadedPackData: [alphaData],
    });
  });

  it('fails a pack whose file does not come, leaving it out of loadPacks', async () => {
    ready();
    pin('gamma', ALPHA);
    pin('alpha', ALPHA);
    await flush();
    expect(canvas.getState().packs['gamma']).toEqual({
      state: 'failed',
      message: '팩 파일을 가져오지 못했습니다(404)',
    });
    const sent = loadPacksSent().at(-1)?.['packs'] as { id: string }[];
    expect(sent.map(({ id }) => id)).toEqual(['alpha']);
  });

  it('does not fetch a pinned build again when another pack is pinned', async () => {
    ready();
    pin('alpha', ALPHA);
    await flush();
    const alphaFetches = () => fetchPack.mock.calls.filter(([url]) => url.includes('/alpha/'));
    expect(alphaFetches()).toHaveLength(2);
    pin('beta', BETA);
    await flush();
    expect(alphaFetches()).toHaveLength(2);
    expect(loadPacksSent()).toHaveLength(2);
  });

  it('sends one empty loadPacks when the last pack is unpinned, then nothing', async () => {
    ready();
    pin('alpha', ALPHA);
    await flush();
    pin('alpha', null);
    await flush();
    expect(loadPacksSent().at(-1)?.['packs']).toEqual([]);
    expect(canvas.getState()).toMatchObject({ packs: {}, loadedPackData: [] });
    const count = loadPacksSent().length;
    store.getState().loadDocument(smallDocument());
    await flush();
    expect(loadPacksSent()).toHaveLength(count);
  });

  it('syncs the packs of a document loaded after ready, and drops a fetch made out of date', async () => {
    ready();
    const withAlpha = { ...smallDocument(), packs: { alpha: ALPHA } };
    store.getState().loadDocument(withAlpha);
    // Replaced before its files arrive: only the newer document's packs go out.
    store.getState().loadDocument({ ...smallDocument(), packs: { beta: BETA } });
    await flush();
    const sent = loadPacksSent().map((m) => (m['packs'] as { id: string }[]).map(({ id }) => id));
    expect(sent).toEqual([['beta']]);
  });

  it('asks a runtime that comes up again for the packs again', async () => {
    store.getState().loadDocument({ ...smallDocument(), packs: { alpha: ALPHA } });
    ready();
    await flush();
    expect(loadPacksSent()).toHaveLength(1);
    ready();
    await flush();
    expect(loadPacksSent()).toHaveLength(2);
    // The second time the files came from the earlier fetch.
    expect(fetchPack).toHaveBeenCalledTimes(2);
  });

  it('ignores a packsLoaded answer about packs the document no longer pins', async () => {
    ready();
    pin('alpha', ALPHA);
    pin('beta', BETA);
    await flush();
    pin('alpha', null);
    pin('beta', null);
    await flush();
    send({
      type: 'packsLoaded',
      loaded: ['alpha'],
      failed: [{ id: 'beta', code: 'HASH_MISMATCH', message: 'late answer' }],
      palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
    });
    expect(canvas.getState().packs).toEqual({});
    expect(canvas.getState().loadedPackData).toEqual([]);
  });

  it('turns a failed pack into loaded when a later answer loads it, and its alert goes', async () => {
    const view = render(createElement(PackAlerts, { canvasStore: canvas }));
    ready();
    pin('alpha', ALPHA);
    await flush();
    const answer = (loaded: string[], failed: PackFailure[]) =>
      act(() => send({ type: 'packsLoaded', loaded, failed, palette: [UI_KIT_ENTRY] }));
    answer([], [{ id: 'alpha', code: 'IMPORT_FAILED', message: 'threw' }]);
    expect(canvas.getState().packs['alpha']?.state).toBe('failed');
    expect(view.queryByRole('alert')).not.toBeNull();
    answer(['alpha'], []);
    expect(canvas.getState().packs['alpha']).toEqual({ state: 'loaded' });
    expect(canvas.getState().loadedPackData).toEqual([alphaData]);
    expect(view.queryByRole('alert')).toBeNull();
    view.unmount();
  });

  it('after dispose, a fetch that finishes sends no loadPacks and leaves the store as it was', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = fetchPack.getMockImplementation()!;
    fetchPack.mockImplementation(async (url) => {
      await held;
      return inner(url);
    });
    ready();
    pin('alpha', ALPHA);
    const before = canvas.getState();
    expect(before.packs).toEqual({ alpha: { state: 'loading' } });
    bridge?.dispose();
    bridge = null;
    release();
    await flush();
    expect(fetchPack).toHaveBeenCalled();
    expect(loadPacksSent()).toEqual([]);
    expect(canvas.getState()).toBe(before);
  });

  describe('a pack pinned at another build (T4.8)', () => {
    const ALPHA_2: PackRef = { version: '1.1.0', adapter: '1.0.0', sha256: 'd'.repeat(64) };
    const alpha2Data = { id: 'alpha', version: '1.1.0', components: [], dependencies: {} };
    const loadBoth = async () => {
      ready();
      pin('alpha', ALPHA);
      pin('beta', BETA);
      await flush();
      send({
        type: 'packsLoaded',
        loaded: ['alpha', 'beta'],
        failed: [],
        palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
      });
      expect(canvas.getState().loadedPackData).toEqual([alphaData, betaData]);
    };

    it('drops only that pack from the loaded data at once, and takes the new data once it loads', async () => {
      FILES['/api/packs/alpha/1.1.0/1.0.0/pack.js'] = 'alpha 2 code';
      FILES['/api/packs/alpha/1.1.0/1.0.0/pack.json'] = JSON.stringify(alpha2Data);
      try {
        await loadBoth();
        pin('alpha', ALPHA_2);
        // Before any fetch finishes: the old alpha is gone, beta stays.
        expect(canvas.getState().loadedPackData).toEqual([betaData]);
        await flush();
        expect(canvas.getState().loadedPackData).toEqual([betaData]);
        send({
          type: 'packsLoaded',
          loaded: ['alpha', 'beta'],
          failed: [],
          palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
        });
        expect(canvas.getState().loadedPackData).toEqual([alpha2Data, betaData]);
      } finally {
        delete FILES['/api/packs/alpha/1.1.0/1.0.0/pack.js'];
        delete FILES['/api/packs/alpha/1.1.0/1.0.0/pack.json'];
      }
    });

    it('keeps the loaded data when the ref is the same build (another pack pinned, or the same ref again)', async () => {
      await loadBoth();
      pin('gamma', ALPHA);
      expect(canvas.getState().loadedPackData).toEqual([alphaData, betaData]);
      // An equal ref in a new object: the same build.
      pin('alpha', { ...ALPHA });
      expect(canvas.getState().loadedPackData).toEqual([alphaData, betaData]);
    });

    it('does not take the old data back from a late answer to the loadPacks before the re-pin', async () => {
      await loadBoth();
      // The new build's files are missing (404): alpha fails, nothing new loads.
      pin('alpha', ALPHA_2);
      send({
        type: 'packsLoaded',
        loaded: ['alpha', 'beta'],
        failed: [],
        palette: [UI_KIT_ENTRY, ALPHA_ENTRY],
      });
      expect(canvas.getState().loadedPackData).toEqual([betaData]);
      await flush();
      expect(canvas.getState().packs['alpha']).toEqual({
        state: 'failed',
        message: '팩 파일을 가져오지 못했습니다(404)',
      });
    });

    it('drops the loaded data of a re-pin that differs only in sha256, or only in cssSha256', async () => {
      await loadBoth();
      pin('alpha', { ...ALPHA, sha256: 'e'.repeat(64) });
      expect(canvas.getState().loadedPackData).toEqual([betaData]);
      pin('beta', { ...BETA, cssSha256: 'f'.repeat(64) });
      expect(canvas.getState().loadedPackData).toEqual([]);
    });
  });

  describe('a canvas that stops while packs load', () => {
    const holdFetches = () => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inner = fetchPack.getMockImplementation()!;
      fetchPack.mockImplementation(async (url) => {
        await held;
        return inner(url);
      });
      return () => release();
    };
    const refuseLoad = () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      send({ type: 'error', scope: 'message', code: 'invalid-load', message: 'doc: invalid' });
    };

    it('fails a pack still loading, before or after its files came, and keeps it failed', async () => {
      const release = holdFetches();
      ready();
      pin('alpha', ALPHA);
      expect(packDataLoading(canvas.getState())).toBe(true);
      refuseLoad();
      expect(canvas.getState()).toMatchObject({
        status: 'failed',
        failure: 'rejectedLoad',
        packs: { alpha: { state: 'failed', message: STOPPED_PACK_REASON } },
      });
      expect(packDataLoading(canvas.getState())).toBe(false);
      release();
      await flush();
      expect(canvas.getState().packs['alpha']).toEqual({
        state: 'failed',
        message: '캔버스가 멈춰 팩을 불러오지 못했습니다',
      });
    });

    it('turns a pack waiting for packsLoaded into failed, and leaves a loaded or failed pack as it was', async () => {
      ready();
      pin('alpha', ALPHA);
      pin('gamma', ALPHA);
      pin('beta', BETA);
      await flush();
      send({ type: 'packsLoaded', loaded: ['alpha'], failed: [], palette: [UI_KIT_ENTRY] });
      const { alpha, gamma } = canvas.getState().packs;
      expect(alpha).toEqual({ state: 'loaded' });
      expect(gamma?.state).toBe('failed');
      expect(canvas.getState().packs['beta']).toEqual({ state: 'loading' });
      refuseLoad();
      expect(canvas.getState().packs['beta']).toEqual({
        state: 'failed',
        message: STOPPED_PACK_REASON,
      });
      expect(canvas.getState().packs['alpha']).toBe(alpha);
      expect(canvas.getState().packs['gamma']).toBe(gamma);
    });

    it('lets the code panel generate a document without pack nodes once the canvas stopped', async () => {
      // The panel reads the module canvas store: run this bridge on it.
      const initial = globalCanvasStore.getState();
      bridge?.dispose();
      bridge = createRuntimeBridge({
        iframe,
        nonce: NONCE,
        store,
        canvasStore: globalCanvasStore,
        fetchPack,
      });
      const generate = vi.fn<CodegenClient['generate']>(async () => null);
      const view = render(
        createElement(EditorStoreProvider, {
          store,
          children: createElement(CodePanel, {
            client: { generate, zip: vi.fn() },
            active: true,
            blocked: null,
          }),
        }),
      );
      try {
        holdFetches();
        ready();
        act(() => pin('alpha', ALPHA));
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(view.getByTestId('codeview-blocked').textContent).toBe('팩을 불러오는 중입니다');
        expect(generate).not.toHaveBeenCalled();
        act(() => refuseLoad());
        await vi.waitFor(() => expect(generate).toHaveBeenCalled());
        expect(view.queryByTestId('codeview-blocked')).toBeNull();
      } finally {
        view.unmount();
        globalCanvasStore.setState(initial, true);
      }
    });
  });

  it('fetches a pack again on the next sync after HASH_MISMATCH, but not after another failure', async () => {
    const fetchesOf = (id: string) =>
      fetchPack.mock.calls.filter(([url]) => url.includes(`/${id}/`)).length;
    ready();
    pin('alpha', ALPHA);
    pin('beta', BETA);
    await flush();
    expect([fetchesOf('alpha'), fetchesOf('beta')]).toEqual([2, 3]);
    send({
      type: 'packsLoaded',
      loaded: [],
      failed: [
        { id: 'alpha', code: 'HASH_MISMATCH', message: 'bytes broke' },
        { id: 'beta', code: 'IMPORT_FAILED', message: 'threw' },
      ],
      palette: [UI_KIT_ENTRY],
    });
    // A new doc.packs object: the next sync.
    pin('gamma', ALPHA);
    await flush();
    expect(fetchesOf('alpha')).toBe(4);
    expect(fetchesOf('beta')).toBe(3);
  });
});
