import { message, type RuntimeMessageBody } from '@linkly/canvas-runtime/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindInteractionStateToSelection,
  createSelectionStore,
  type SelectionStore,
} from '../selection/selectionStore';
import { createEditorStore, type EditorStore } from '../store';
import { frame, smallDocument, text } from '../store/testDocument';
import { createCanvasStore, type CanvasStore } from './canvasStore';
import { componentDocument, variantDocument } from './componentTestDocument';
import { createRuntimeBridge, type RuntimeBridge } from './runtimeBridge';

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

const NONCE = 'nonce-1';

beforeEach(() => {
  iframe = document.createElement('iframe');
  document.body.append(iframe);
  posted = [];
  vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((data: unknown) => {
    posted.push(data as (typeof posted)[number]);
  });
  store = createEditorStore({ doc: smallDocument() });
  canvas = createCanvasStore();
  bridge = createRuntimeBridge({ iframe, nonce: NONCE, store, canvasStore: canvas });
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
const send = (body: RuntimeMessageBody, nonce = NONCE) => fromRuntime({ ...message(body), nonce });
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
      message({
        type: 'load',
        doc: store.getState().doc,
        rootId: 'root',
        docVersion: 1,
        loadId: 1,
      }),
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
    expect(posted.at(-1)).toMatchObject({ type: 'load', docVersion: 1, loadId: 2 });

    const next = { ...smallDocument(), nodes: { ...smallDocument().nodes, extra: frame('extra') } };
    store.getState().loadDocument(next);
    expect(posted.at(-1)).toEqual(
      message({ type: 'load', doc: next, rootId: 'root', docVersion: 0, loadId: 3 }),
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
      loadId: 1,
      docVersion: 0,
      full: true,
      rects: { a: r(0), b: r(1) },
      removed: [],
      contentHeight: 700,
    });
    send({
      type: 'rects',
      loadId: 1,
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
    send({
      type: 'rects',
      loadId: 1,
      docVersion: 2,
      full: true,
      rects: {},
      removed: [],
      contentHeight: 0,
    });
    expect(canvas.getState().rects).toEqual({});
  });

  it('drops rects of an older load, and clears the rects when it sends a load', () => {
    ready();
    const r = { x: 0, y: 0, width: 10, height: 10 };
    const rects = (loadId: number, docVersion: number) =>
      send({
        type: 'rects',
        loadId,
        docVersion,
        full: true,
        rects: { a: r },
        removed: [],
        contentHeight: 100,
      });
    rects(1, 5);
    expect(canvas.getState()).toMatchObject({ rects: { a: r }, rectsVersion: 5 });

    store.getState().loadDocument({ ...smallDocument() }); // load #2, docVersion 0
    expect(canvas.getState()).toMatchObject({ rects: {}, rectsVersion: 0 });
    rects(1, 9); // the old document, measured late: a higher docVersion, wrong load
    expect(canvas.getState()).toMatchObject({ rects: {}, rectsVersion: 0 });
    rects(0, 0); // before any load
    expect(canvas.getState().rects).toEqual({});
    rects(2, 0);
    expect(canvas.getState()).toMatchObject({ rects: { a: r }, rectsVersion: 0 });
  });

  it('ignores a message without this iframe’s nonce', () => {
    send({ type: 'ready', palette: PALETTE }, 'nonce-2');
    expect(canvas.getState().status).toBe('connecting');
    expect(posted).toEqual([]);
    ready();
    expect(canvas.getState().status).toBe('ready');
  });

  it('fails as navigated on the second frame load and stops talking to the frame', () => {
    ready();
    iframe.dispatchEvent(new Event('load'));
    expect(canvas.getState().status).toBe('ready'); // the runtime page itself
    const sent = posted.length;

    iframe.dispatchEvent(new Event('load'));
    expect(canvas.getState()).toMatchObject({ status: 'failed', failure: 'navigated' });
    insertText('t1');
    store.getState().loadDocument({ ...smallDocument() });
    ready(); // whatever the frame holds now is not listened to
    send({ type: 'needLoad' });
    expect(posted.length).toBe(sent);
    expect(canvas.getState().status).toBe('failed');
  });

  it('answers hitTest with [] once the frame navigated', async () => {
    ready();
    const pending = bridge!.hitTest(1, 1);
    iframe.dispatchEvent(new Event('load'));
    iframe.dispatchEvent(new Event('load'));
    await expect(pending).resolves.toEqual([]);
    await expect(bridge!.hitTest(2, 2)).resolves.toEqual([]);
  });

  it('fails as rejectedLoad when the runtime refuses the load, and stops sending', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    ready();
    send({ type: 'error', scope: 'message', message: 'doc: invalid' }); // not about a load
    expect(canvas.getState().status).toBe('ready');
    send({ type: 'error', scope: 'message', code: 'invalid-load', message: 'doc: invalid' });
    expect(canvas.getState()).toMatchObject({ status: 'failed', failure: 'rejectedLoad' });
    const sent = posted.length;
    insertText('t1');
    expect(posted.length).toBe(sent);
  });

  it('ignores messages from another origin or another window', () => {
    const body = { ...message({ type: 'ready', palette: PALETTE }), nonce: NONCE };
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
    bridge = createRuntimeBridge({ iframe, nonce: NONCE, store, canvasStore: canvas });
    vi.advanceTimersByTime(4999);
    expect(canvas.getState().status).toBe('connecting');
    vi.advanceTimersByTime(1);
    expect(canvas.getState()).toMatchObject({ status: 'failed', failure: 'timeout' });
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

describe('the root follows the surface', () => {
  const useComponentDocument = () => {
    bridge?.dispose();
    store = createEditorStore({ doc: componentDocument() });
    bridge = createRuntimeBridge({ iframe, nonce: NONCE, store, canvasStore: canvas });
  };
  const setRoots = () => posted.filter((m) => m.type === 'setRoot');

  it('sends setRoot exactly once per surface change, and none for the same surface again', () => {
    useComponentDocument();
    ready();
    expect(store.getState().setSurface({ kind: 'component', id: 'cmp_row' })).toBe(true);
    expect(setRoots()).toEqual([message({ type: 'setRoot', rootId: 'row' })]);
    store.getState().setSurface({ kind: 'component', id: 'cmp_row' });
    store.getState().setBreakpoint('mobile');
    expect(setRoots()).toHaveLength(1);
    store.getState().setSurface({ kind: 'page' });
    expect(setRoots().map((m) => m['rootId'])).toEqual(['row', 'root']);
  });

  it('loads the shown surface root, and sends nothing before ready', () => {
    useComponentDocument();
    store.getState().setSurface({ kind: 'component', id: 'cmp_row' });
    expect(posted).toEqual([]);
    ready();
    expect(posted).toEqual([
      message({ type: 'load', doc: store.getState().doc, rootId: 'row', docVersion: 0, loadId: 1 }),
    ]);
  });

  it('sends the ops before the root when an undo changes both', () => {
    useComponentDocument();
    ready();
    store.getState().setSurface({ kind: 'component', id: 'cmp_row' });
    store.getState().dispatch({ t: 'setText', id: 'name', text: 'Carol' });
    store.getState().setSurface({ kind: 'page' });
    expect(types().slice(-1)).toEqual(['setRoot']);
    store.getState().undo();
    expect(types().slice(-2)).toEqual(['applyOps', 'setRoot']);
    expect(posted.at(-1)).toMatchObject({ rootId: 'row' });
    expect(setRoots()).toHaveLength(3);
  });

  it('goes back to the page root when the shown component is removed', () => {
    useComponentDocument();
    ready();
    store.getState().setSurface({ kind: 'component', id: 'cmp_row' });
    // A failing op changes nothing and sends nothing.
    expect(store.getState().dispatch({ t: 'remove', id: 'ghost' }).ok).toBe(false);
    expect(types()).toEqual(['load', 'setRoot']);
    const removed = store.getState().dispatch([
      { t: 'remove', id: 'inst1' },
      { t: 'remove', id: 'inst2' },
      { t: 'removeComponent', id: 'cmp_row' },
    ]);
    expect(removed.ok).toBe(true);
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(posted.at(-1)).toEqual(message({ type: 'setRoot', rootId: 'root' }));
  });
});

describe('variant preview (previewVariant)', () => {
  const ROW = { kind: 'component', id: 'cmp_row' } as const;
  const previews = () => posted.filter((m) => m.type === 'previewVariant').map((m) => m['choice']);

  beforeEach(() => {
    store.getState().loadDocument(variantDocument());
  });

  it('sends the target on the original, then null when every variant is chosen again', () => {
    ready();
    store.getState().setSurface(ROW);
    store.getState().setVariantTarget('size', 'lg');
    store.getState().setVariantTarget('tone', 'dark');
    store.getState().setVariantTarget('size', null);
    store.getState().setVariantTarget('tone', null);
    expect(previews()).toEqual([
      { size: 'lg' },
      { size: 'lg', tone: 'dark' },
      { tone: 'dark' },
      null,
    ]);
  });

  it('sends null on going back to the page, after the root', () => {
    ready();
    store.getState().setSurface(ROW);
    store.getState().setVariantTarget('size', 'sm');
    posted = [];
    store.getState().setSurface({ kind: 'page' });
    expect(types()).toEqual(['setRoot', 'previewVariant']);
    expect(previews()).toEqual([null]);
  });

  it('sends the renamed-away option drop after the ops, and nothing for unrelated edits', () => {
    ready();
    store.getState().setSurface(ROW);
    store.getState().setVariantTarget('size', 'lg');
    store.getState().setVariantTarget('tone', 'dark');
    posted = [];
    store.getState().dispatch({ t: 'setText', id: 'name', text: 'Zed' });
    expect(types()).toEqual(['applyOps']);
    const variants = store.getState().doc.components['cmp_row']!.variants!;
    store.getState().dispatch({
      t: 'setComponent',
      id: 'cmp_row',
      patch: { variants: variants.filter((axis) => axis.name !== 'tone') },
    });
    expect(types()).toEqual(['applyOps', 'applyOps', 'previewVariant']);
    expect(previews()).toEqual([{ size: 'lg' }]);
  });

  it('sends nothing before ready, and the target again to a runtime that restarts', () => {
    store.getState().setSurface(ROW);
    store.getState().setVariantTarget('size', 'lg');
    expect(previews()).toEqual([]);
    ready();
    ready();
    expect(previews()).toEqual([{ size: 'lg' }, { size: 'lg' }]);
  });
});

describe('state preview (forceState)', () => {
  let selection: SelectionStore;
  let unbind: () => void;

  beforeEach(() => {
    bridge?.dispose();
    selection = createSelectionStore();
    unbind = bindInteractionStateToSelection(selection, store);
    bridge = createRuntimeBridge({
      iframe,
      nonce: NONCE,
      store,
      canvasStore: canvas,
      selectedId: () => selection.getState().selected.at(-1),
    });
    selection.getState().select(['a']);
  });
  afterEach(() => unbind());

  const forces = () =>
    posted.filter((m) => m.type === 'forceState').map((m) => [m['id'], m['state']]);

  it('sends the selected node and state, then clears it on the base tab', () => {
    ready();
    store.getState().setInteractionState('hover');
    store.getState().setInteractionState('active');
    store.getState().setInteractionState(null);
    expect(forces()).toEqual([
      ['a', 'hover'],
      ['a', 'active'],
      [null, null],
    ]);
    expect(posted.at(-1)).toEqual(message({ type: 'forceState', id: null, state: null }));
  });

  it('clears the preview when the selection, the surface or the breakpoint changes', () => {
    ready();
    store.getState().setInteractionState('focus');
    selection.getState().select(['b']);
    expect(forces()).toEqual([
      ['a', 'focus'],
      [null, null],
    ]);
    store.getState().setInteractionState('hover');
    store.getState().setBreakpoint('tablet');
    expect(forces().slice(-2)).toEqual([
      ['b', 'hover'],
      [null, null],
    ]);
  });

  it('clears the preview when another node joins the selection with the same primary', () => {
    ready();
    store.getState().setInteractionState('hover');
    selection.getState().select(['b', 'a']);
    expect(forces()).toEqual([
      ['a', 'hover'],
      [null, null],
    ]);
  });

  it('sends the preview again to a runtime that sends ready again', () => {
    ready();
    store.getState().setInteractionState('hover');
    ready();
    expect(types()).toEqual(['load', 'forceState', 'load', 'forceState']);
    expect(forces()).toEqual([
      ['a', 'hover'],
      ['a', 'hover'],
    ]);
  });

  it('sends nothing before ready, nothing without a selection, and the state on ready', () => {
    store.getState().setInteractionState('disabled');
    expect(forces()).toEqual([]);
    ready();
    expect(types()).toEqual(['load', 'forceState']);
    expect(forces()).toEqual([['a', 'disabled']]);

    selection.getState().clear();
    store.getState().setInteractionState('hover');
    // No node to preview on: the runtime already has none, so nothing is sent.
    expect(forces()).toEqual([
      ['a', 'disabled'],
      [null, null],
    ]);
  });
});

describe('text editing through the bridge', () => {
  it('sends startTextEdit and cancelTextEdit once the runtime is ready', () => {
    expect(bridge!.startTextEdit('label')).toBe(false);
    expect(posted).toEqual([]);
    ready();
    expect(bridge!.startTextEdit('label')).toBe(true);
    bridge!.cancelTextEdit();
    expect(types().slice(-2)).toEqual(['startTextEdit', 'cancelTextEdit']);
    expect(posted.at(-2)).toMatchObject({ type: 'startTextEdit', id: 'label' });
  });

  it('passes textEditEnd to onTextEditEnd', () => {
    bridge?.dispose();
    const ends: unknown[] = [];
    bridge = createRuntimeBridge({
      iframe,
      nonce: NONCE,
      store,
      canvasStore: canvas,
      onTextEditEnd: (end) => ends.push(end),
    });
    send({ type: 'textEditEnd', id: 'label', text: 'Bye', committed: true });
    expect(ends).toEqual([{ id: 'label', text: 'Bye', committed: true }]);
  });

  it('drops a textEditEnd with too long text or a wrong nonce', () => {
    bridge?.dispose();
    const ends: unknown[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    bridge = createRuntimeBridge({
      iframe,
      nonce: NONCE,
      store,
      canvasStore: canvas,
      onTextEditEnd: (end) => ends.push(end),
    });
    send({ type: 'textEditEnd', id: 'label', text: 'x'.repeat(10001), committed: true });
    send({ type: 'textEditEnd', id: 'label', text: 'x', committed: true }, 'other-nonce');
    expect(ends).toEqual([]);
  });
});
