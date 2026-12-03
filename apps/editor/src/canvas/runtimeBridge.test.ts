import { message, type RuntimeMessageBody } from '@linkly/canvas-runtime/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditorStore, type EditorStore } from '../store';
import { frame, smallDocument, text } from '../store/testDocument';
import { createCanvasStore, type CanvasStore } from './canvasStore';
import { createRuntimeBridge, firstRootId, type RuntimeBridge } from './runtimeBridge';

const PALETTE = [
  {
    pack: '@linkly/ui-kit',
    name: 'Button',
    category: '기본',
    defaultSize: { width: 'hug' as const, height: 'hug' as const },
    canHaveChildren: false,
    props: {},
  },
];

let iframe: HTMLIFrameElement;
let store: EditorStore;
let canvas: CanvasStore;
let bridge: RuntimeBridge | null;
let posted: { type: string; [key: string]: unknown }[];

beforeEach(() => {
  iframe = document.createElement('iframe');
  document.body.append(iframe);
  posted = [];
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((data: unknown) => {
    posted.push(data as (typeof posted)[number]);
  });
  store = createEditorStore({ doc: smallDocument() });
  canvas = createCanvasStore();
  bridge = createRuntimeBridge({ iframe, store, canvasStore: canvas });
});

afterEach(() => {
  bridge?.dispose();
  bridge = null;
  iframe.remove();
  vi.useRealTimers();
});

/** A message event as the runtime iframe would send it (overridable origin/source). */
function fromRuntime(data: unknown, from: { origin?: string; source?: unknown } = {}) {
  const event = new MessageEvent('message', { data, origin: from.origin ?? 'null' });
  Object.defineProperty(event, 'source', { value: from.source ?? iframe.contentWindow });
  window.dispatchEvent(event);
}
const send = (body: RuntimeMessageBody) => fromRuntime(message(body));
const ready = () => send({ type: 'ready', palette: PALETTE });
const types = () => posted.map((m) => m.type);
const insertText = (id: string) =>
  store.getState().dispatch({ t: 'insert', parent: 'root', index: 0, nodes: [text(id, id)] });

describe('createRuntimeBridge', () => {
  it('starts connecting, then on ready keeps the palette and sends the current document', () => {
    expect(canvas.getState().status).toBe('connecting');
    insertText('t0'); // before ready: not sent, but part of the doc that load carries
    expect(posted).toEqual([]);
    ready();
    expect(canvas.getState()).toMatchObject({ status: 'ready', palette: PALETTE });
    expect(posted).toEqual([
      message({ type: 'load', doc: store.getState().doc, rootId: 'root', docVersion: 1 }),
    ]);
  });

  it('sends dispatch, undo and redo as applyOps with the store docVersion', () => {
    ready();
    insertText('t1');
    store.getState().undo();
    store.getState().redo();
    expect(posted.slice(1).map((m) => [m.type, m['docVersion']])).toEqual([
      ['applyOps', 1],
      ['applyOps', 2],
      ['applyOps', 3],
    ]);
    expect(posted[2]).toMatchObject({ ops: [{ t: 'remove', id: 't1' }] });
  });

  it('does not send commit (its ops already went out) but sends cancel', () => {
    ready();
    const s = store.getState();
    s.beginTransaction('drag');
    insertText('t1');
    insertText('t2');
    s.commitTransaction();
    expect(types()).toEqual(['load', 'applyOps', 'applyOps']);

    s.beginTransaction('drag');
    insertText('t3');
    s.cancelTransaction();
    expect(types()).toEqual(['load', 'applyOps', 'applyOps', 'applyOps', 'applyOps']);
    expect(posted.at(-1)).toMatchObject({ ops: [{ t: 'remove', id: 't3' }], docVersion: 4 });
  });

  it('sends nothing for an op that fails or changes nothing', () => {
    ready();
    expect(store.getState().dispatch({ t: 'remove', id: 'ghost' }).ok).toBe(false);
    expect(types()).toEqual(['load']);
  });

  it('answers needLoad and a replaced document (loadDocument) with load', () => {
    ready();
    insertText('t1');
    send({ type: 'needLoad' });
    expect(posted.at(-1)).toMatchObject({ type: 'load', docVersion: 1 });

    const next = { ...smallDocument(), nodes: { ...smallDocument().nodes, extra: frame('extra') } };
    store.getState().loadDocument(next);
    expect(posted.at(-1)).toEqual(
      message({ type: 'load', doc: next, rootId: 'root', docVersion: 0 }),
    );
  });

  it('sends setRoot when the first page appears', () => {
    const empty = { ...smallDocument(), pages: {} };
    store.getState().loadDocument(empty);
    ready();
    expect(posted.at(-1)).toMatchObject({ type: 'load', rootId: null });
    store.getState().dispatch({
      t: 'addPage',
      page: { id: 'p2', name: 'Two', route: '/two', root: 'r2' },
      nodes: [frame('r2')],
    });
    expect(types().slice(-2)).toEqual(['applyOps', 'setRoot']);
    expect(posted.at(-1)).toMatchObject({ rootId: 'r2' });
  });

  it('keeps rects: full replaces, partial merges and drops removed', () => {
    ready();
    const r = (y: number) => ({ x: 0, y, width: 10, height: 10 });
    send({
      type: 'rects',
      docVersion: 0,
      full: true,
      rects: { a: r(0), b: r(1) },
      removed: [],
      contentHeight: 700,
    });
    send({
      type: 'rects',
      docVersion: 1,
      full: false,
      rects: { a: r(5) },
      removed: ['b'],
      contentHeight: 650,
    });
    expect(canvas.getState()).toMatchObject({
      rects: { a: r(5) },
      rectsVersion: 1,
      contentHeight: 650,
    });
    send({ type: 'rects', docVersion: 2, full: true, rects: {}, removed: [], contentHeight: 0 });
    expect(canvas.getState().rects).toEqual({});
  });

  it('ignores messages from another origin or another window', () => {
    const body = message({ type: 'ready', palette: PALETTE });
    fromRuntime(body, { origin: 'http://localhost:5174' });
    fromRuntime(body, { source: window });
    expect(canvas.getState().status).toBe('connecting');
    expect(posted).toEqual([]);
  });

  it('warns once and ignores a message outside the protocol', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fromRuntime({ channel: 'linkly-canvas', v: 1, type: 'ready' });
    fromRuntime('hello');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatch(/^\[canvas\] ignored a runtime message/);
    expect(canvas.getState().status).toBe('connecting');
  });

  it('keeps the last runtime error', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    send({ type: 'error', scope: 'op', code: 'NODE_NOT_FOUND', message: 'gone' });
    expect(canvas.getState().lastError).toEqual({
      scope: 'op',
      code: 'NODE_NOT_FOUND',
      message: 'gone',
    });
  });

  it('becomes failed when ready does not come within 5 seconds', () => {
    bridge?.dispose();
    vi.useFakeTimers();
    bridge = createRuntimeBridge({ iframe, store, canvasStore: canvas });
    vi.advanceTimersByTime(4999);
    expect(canvas.getState().status).toBe('connecting');
    vi.advanceTimersByTime(1);
    expect(canvas.getState().status).toBe('failed');
  });

  it('stops listening after dispose', () => {
    bridge?.dispose();
    bridge = null;
    ready();
    insertText('t1');
    expect(canvas.getState().status).toBe('connecting');
    expect(posted).toEqual([]);
  });
});

describe('hitTest', () => {
  it('resolves with the ids the runtime answers', async () => {
    ready();
    const result = bridge!.hitTest(5, 6);
    expect(posted.at(-1)).toMatchObject({ type: 'hitTest', requestId: 0, x: 5, y: 6 });
    send({ type: 'hit', requestId: 0, nodeIds: ['a1', 'a', 'root'] });
    await expect(result).resolves.toEqual(['a1', 'a', 'root']);
  });

  it('resolves to [] after 500 ms without an answer', async () => {
    vi.useFakeTimers();
    ready();
    const result = bridge!.hitTest(0, 0);
    vi.advanceTimersByTime(500);
    await expect(result).resolves.toEqual([]);
    send({ type: 'hit', requestId: 0, nodeIds: ['late'] }); // too late: ignored
  });

  it('resolves to [] before ready and on dispose', async () => {
    await expect(bridge!.hitTest(0, 0)).resolves.toEqual([]);
    expect(posted).toEqual([]);
    ready();
    const pending = bridge!.hitTest(1, 1);
    bridge!.dispose();
    await expect(pending).resolves.toEqual([]);
  });
});

describe('firstRootId', () => {
  it('is the first page root, or null without pages', () => {
    expect(firstRootId(smallDocument())).toBe('root');
    expect(firstRootId({ ...smallDocument(), pages: {} })).toBeNull();
  });
});
