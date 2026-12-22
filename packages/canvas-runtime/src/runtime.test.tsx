// @vitest-environment jsdom
import type { CanvasNode, Op } from '@linkly/ir';
import { createRegistry } from '@linkly/registry';
import { UI_KIT_CSS, uiKitPack } from '@linkly/ui-kit';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { message, type EditorMessageBody, type RuntimeMessage } from './protocol';
import { sha256Hex } from './packLoader';
import { hitTest, startRuntime, type Runtime, type RuntimeOptions } from './runtime';

const EDITOR = 'http://editor.test';
const NONCE = 'nonce-1';

const STACK = {
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
} as const;

const frame = (id: string, children: string[] = []): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: STACK,
  style: {},
  children,
});

const button = (id: string, label: string): CanvasNode => ({
  id,
  kind: 'instance',
  component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
  props: { label },
  layout: { mode: 'none' },
  style: { width: 120 },
  children: [],
});

const docOf = (nodes: CanvasNode[]) => ({
  schemaVersion: 1 as const,
  pages: { home: { id: 'home', name: 'Home', route: '/', root: nodes[0]!.id } },
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  components: {},
  tokens: {},
});

// jsdom has no layout: a node's box is its computed width (from the renderer's
// <style>) and a fixed height, stacked by document order.
function fakeLayout() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const all = [...document.querySelectorAll('[data-lc-id]')];
    const index = Math.max(0, all.indexOf(this));
    const width = parseFloat(getComputedStyle(this).width) || 0;
    return new DOMRect(0, index * 40, width, 32);
  });
}

let frames: FrameRequestCallback[] = [];
let runtime: Runtime | null = null;

beforeEach(() => {
  frames = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  fakeLayout();
});

afterEach(() => {
  act(() => runtime?.dispose());
  runtime = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function setup(options: Pick<RuntimeOptions, 'packs'> = {}) {
  const posted: RuntimeMessage[] = [];
  const parent = {
    postMessage: vi.fn((data: RuntimeMessage, origin: string) => {
      expect(origin).toBe(EDITOR);
      expect(data.nonce).toBe(NONCE);
      posted.push(data);
    }),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  act(() => {
    runtime = startRuntime({
      win: window,
      parent,
      editorOrigin: EDITOR,
      nonce: NONCE,
      container,
      registry,
      extraCss: UI_KIT_CSS,
      ...options,
    });
  });

  /** Delivers `data` as a message event (default: from the editor). */
  const deliver = (data: unknown, from: { origin?: string; source?: unknown } = {}) => {
    const event = new MessageEvent('message', { data, origin: from.origin ?? EDITOR });
    Object.defineProperty(event, 'source', { value: from.source ?? parent });
    act(() => {
      window.dispatchEvent(event);
    });
  };
  const send = (body: EditorMessageBody) => deliver(message(body));

  /** Lets observers fire, then runs every pending animation frame. */
  const flushFrames = async () => {
    await act(async () => {
      await Promise.resolve();
    });
    const pending = frames;
    frames = [];
    act(() => {
      for (const cb of pending) cb(0);
    });
  };

  const ofType = <T extends RuntimeMessage['type']>(type: T) =>
    posted.filter((m): m is Extract<RuntimeMessage, { type: T }> => m.type === type);

  return { posted, parent, container, send, deliver, flushFrames, ofType };
}

const insert = (parent: string, index: number, node: CanvasNode): Op => ({
  t: 'insert',
  parent,
  index,
  nodes: [node],
});

describe('startRuntime', () => {
  it('sends ready with the ui-kit palette first', () => {
    const { posted } = setup();
    expect(posted[0]?.type).toBe('ready');
    if (posted[0]?.type !== 'ready') return;
    expect(posted[0].palette.map((entry) => entry.name)).toContain('Button');
    expect(posted[0]).toMatchObject({ channel: 'linkly-canvas', v: 1, nonce: NONCE });
  });

  it('renders a loaded document and reports every rect with full: true', async () => {
    const { send, flushFrames, ofType, container } = setup();
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'Hi')]),
      rootId: 'root',
      docVersion: 4,
      loadId: 1,
    });
    expect(container.querySelector('[data-lc-id="b1"]')?.textContent).toBe('Hi');
    await flushFrames();
    const rects = ofType('rects');
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({ full: true, docVersion: 4, removed: [] });
    expect(Object.keys(rects[0]!.rects).sort()).toEqual(['b1', 'root']);
    expect(rects[0]!.rects['b1']).toEqual({ x: 0, y: 40, width: 120, height: 32 });
    expect(rects[0]!.contentHeight).toBeGreaterThanOrEqual(72);
  });

  it('reports rects for a document whose root has no children', async () => {
    const { send, flushFrames, ofType } = setup();
    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 0, loadId: 1 });
    await flushFrames();
    expect(ofType('rects')).toEqual([
      expect.objectContaining({ full: true, rects: { root: expect.any(Object) } }),
    ]);
  });

  it('draws nothing for a null root and still reports (empty)', async () => {
    const { send, flushFrames, ofType, container } = setup();
    send({ type: 'load', doc: docOf([frame('root')]), rootId: null, docVersion: 0, loadId: 1 });
    await flushFrames();
    expect(container.querySelector('[data-lc-id]')).toBeNull();
    expect(ofType('rects')).toEqual([expect.objectContaining({ full: true, rects: {} })]);
  });

  it('applies ops and reports only the node that changed', async () => {
    const { send, flushFrames, ofType, container } = setup();
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'Hi')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    await flushFrames();

    send({
      type: 'applyOps',
      ops: [{ t: 'setStyle', id: 'b1', patch: { width: 200 } }],
      docVersion: 1,
    });
    await flushFrames();
    const rects = ofType('rects');
    expect(rects).toHaveLength(2);
    expect(rects[1]).toMatchObject({ full: false, docVersion: 1, removed: [] });
    expect(rects[1]!.rects).toEqual({ b1: { x: 0, y: 40, width: 200, height: 32 } });

    send({
      type: 'applyOps',
      ops: [{ t: 'setProps', id: 'b1', patch: { label: 'Bye' } }],
      docVersion: 2,
    });
    expect(container.querySelector('[data-lc-id="b1"]')?.textContent).toBe('Bye');
  });

  it('reports a removed node in removed', async () => {
    const { send, flushFrames, ofType } = setup();
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'Hi')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    await flushFrames();
    send({ type: 'applyOps', ops: [{ t: 'remove', id: 'b1' }], docVersion: 1 });
    await flushFrames();
    expect(ofType('rects').at(-1)).toMatchObject({ full: false, removed: ['b1'] });
  });

  it('answers an op that does not apply with error (op, code) and needLoad', async () => {
    const { send, ofType, container } = setup();
    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 0, loadId: 1 });
    send({ type: 'applyOps', ops: [{ t: 'remove', id: 'ghost' }], docVersion: 1 });
    expect(ofType('error')).toEqual([
      expect.objectContaining({ scope: 'op', code: 'NODE_NOT_FOUND' }),
    ]);
    expect(ofType('needLoad')).toHaveLength(1);
    expect(container.querySelector('[data-lc-id="root"]')).not.toBeNull();
  });

  it('asks for a load once when a docVersion is skipped, and drops ops until it comes', () => {
    const { send, ofType, container } = setup();
    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 0, loadId: 1 });
    send({ type: 'applyOps', ops: [insert('root', 0, button('b1', 'A'))], docVersion: 2 });
    send({ type: 'applyOps', ops: [insert('root', 0, button('b2', 'B'))], docVersion: 3 });
    expect(ofType('needLoad')).toHaveLength(1);
    expect(container.querySelector('[data-lc-id="b1"]')).toBeNull();

    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'A')]),
      rootId: 'root',
      docVersion: 3,
      loadId: 1,
    });
    send({ type: 'applyOps', ops: [insert('root', 1, button('b2', 'B'))], docVersion: 4 });
    expect(container.querySelector('[data-lc-id="b2"]')?.textContent).toBe('B');
    expect(ofType('needLoad')).toHaveLength(1);
  });

  it('asks for a load when ops arrive before any document, or repeat a version', () => {
    const { send, ofType } = setup();
    send({ type: 'applyOps', ops: [{ t: 'remove', id: 'x' }], docVersion: 1 });
    expect(ofType('needLoad')).toHaveLength(1);
    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 5, loadId: 1 });
    send({ type: 'applyOps', ops: [insert('root', 0, button('b1', 'A'))], docVersion: 5 });
    expect(ofType('needLoad')).toHaveLength(2);
  });

  it('ignores messages from another origin or another window, without a reply', () => {
    const { deliver, posted, container } = setup();
    const load = message({
      type: 'load',
      doc: docOf([frame('root')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    const before = posted.length;
    deliver(load, { origin: 'http://evil.test' });
    deliver(load, { source: window });
    deliver(load, { origin: 'null' });
    expect(posted.length).toBe(before);
    expect(container.querySelector('[data-lc-id]')).toBeNull();
  });

  it('warns once and reports error (message) for a message outside the schema, then keeps working', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { deliver, send, ofType, container } = setup();
    deliver({ channel: 'linkly-canvas', v: 1, type: 'bogus' });
    deliver({ channel: 'linkly-canvas', v: 2, type: 'setRoot', rootId: 'root' });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatch(/^\[canvas-runtime\] ignored a message/);
    expect(ofType('error').map((e) => e.scope)).toEqual(['message', 'message']);

    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 0, loadId: 1 });
    expect(container.querySelector('[data-lc-id="root"]')).not.toBeNull();
  });

  it('refuses a load outside the schema with error (message, invalid-load)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { deliver, ofType, container } = setup();
    const broken = { ...docOf([frame('root')]), schemaVersion: 99 };
    deliver(
      message({ type: 'load', doc: broken, rootId: 'root', docVersion: 0, loadId: 1 } as never),
    );
    deliver({ channel: 'linkly-canvas', v: 1, type: 'hitTest' });
    expect(ofType('error')).toEqual([
      expect.objectContaining({ scope: 'message', code: 'invalid-load' }),
      expect.not.objectContaining({ code: expect.anything() }),
    ]);
    expect(container.querySelector('[data-lc-id]')).toBeNull();
  });

  it('reports rects with the loadId of the last load', async () => {
    const { send, flushFrames, ofType } = setup();
    send({ type: 'load', doc: docOf([frame('root')]), rootId: 'root', docVersion: 0, loadId: 3 });
    await flushFrames();
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'A')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 4,
    });
    await flushFrames();
    send({
      type: 'applyOps',
      ops: [{ t: 'setStyle', id: 'b1', patch: { width: 90 } }],
      docVersion: 1,
    });
    await flushFrames();
    expect(ofType('rects').map((r) => [r.loadId, r.full])).toEqual([
      [3, true],
      [4, true],
      [4, false],
    ]);
  });

  it('keeps link clicks and form submits from navigating the frame', () => {
    const { send, container } = setup();
    const link = {
      ...button('l1', ''),
      component: { source: 'pack' as const, pack: '@linkly/ui-kit', name: 'Link' },
      props: { label: 'Go', href: 'https://example.com/' },
    };
    send({
      type: 'load',
      doc: docOf([frame('root', ['l1', 'b1']), link, button('b1', 'B')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    const anchor = container.querySelector<HTMLAnchorElement>('[data-lc-id="l1"]');
    expect(anchor?.closest('a')?.getAttribute('href')).toBe('https://example.com/');
    const click = (target: Element) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // A click on the link itself or on something inside it is cancelled …
    expect(click(anchor!)).toBe(true);
    const inner = document.createElement('span');
    anchor!.append(inner);
    expect(click(inner)).toBe(true);
    // … a click elsewhere is left alone.
    expect(click(container.querySelector('[data-lc-id="b1"]')!)).toBe(false);

    const form = document.createElement('form');
    form.action = 'https://example.com/';
    container.append(form);
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });

  it('stops cancelling clicks after dispose', () => {
    const { container } = setup();
    const anchor = document.createElement('a');
    anchor.href = '#top'; // jsdom only follows fragment links: harmless here
    container.append(anchor);
    act(() => runtime?.dispose());
    runtime = null;
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('reports a render error with the node id', () => {
    const { send, ofType } = setup();
    // The root lists a child the document does not have.
    send({
      type: 'load',
      doc: docOf([frame('root', ['ghost'])]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    expect(ofType('error')).toEqual([
      expect.objectContaining({
        scope: 'render',
        nodeId: 'ghost',
        message: 'node ghost does not exist',
      }),
    ]);
  });

  it('reports every rect again after setRoot', async () => {
    const doc = docOf([frame('root', ['b1']), button('b1', 'A'), frame('other')]);
    const { send, flushFrames, ofType } = setup();
    send({ type: 'load', doc, rootId: 'root', docVersion: 0, loadId: 1 });
    await flushFrames();
    send({ type: 'setRoot', rootId: 'other' });
    await flushFrames();
    expect(ofType('rects').at(-1)).toMatchObject({
      full: true,
      rects: { other: expect.any(Object) },
    });
    expect(Object.keys(ofType('rects').at(-1)!.rects)).toEqual(['other']);
  });

  it('answers hitTest with node ids, innermost first', () => {
    const { send, ofType, container } = setup();
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), button('b1', 'A')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    const buttonEl = container.querySelector('[data-lc-id="b1"]')!;
    const rootEl = container.querySelector('[data-lc-id="root"]')!;
    document.elementsFromPoint = vi.fn(() => [buttonEl, rootEl, container, document.body]);
    send({ type: 'hitTest', requestId: 7, x: 5, y: 45 });
    expect(document.elementsFromPoint).toHaveBeenCalledWith(5, 45);
    expect(ofType('hit')).toEqual([
      expect.objectContaining({ requestId: 7, nodeIds: ['b1', 'root'] }),
    ]);
  });

  it('stops listening after dispose', () => {
    const { send, posted } = setup();
    act(() => runtime?.dispose());
    runtime = null;
    const before = posted.length;
    send({ type: 'hitTest', requestId: 1, x: 0, y: 0 });
    expect(posted.length).toBe(before);
  });
});

describe('forceState', () => {
  const hoverable = (id: string): CanvasNode => ({
    ...button(id, id),
    states: { hover: { width: 300 } },
  });

  const loaded = () => {
    const ctx = setup();
    ctx.send({
      type: 'load',
      doc: docOf([frame('root', ['b1', 'b2']), hoverable('b1'), hoverable('b2')]),
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });
    const el = (id: string) => ctx.container.querySelector<HTMLElement>(`[data-lc-id="${id}"]`);
    const forced = () =>
      [...ctx.container.querySelectorAll('[data-lc-force]')].map((e) => [
        e.getAttribute('data-lc-id'),
        e.getAttribute('data-lc-force'),
      ]);
    return { ...ctx, el, forced };
  };

  it('marks the node and draws its state rule', () => {
    const { send, el, forced } = loaded();
    expect(getComputedStyle(el('b1')!).width).toBe('120px');
    send({ type: 'forceState', id: 'b1', state: 'hover' });
    expect(forced()).toEqual([['b1', 'hover']]);
    expect(getComputedStyle(el('b1')!).width).toBe('300px');
    expect(getComputedStyle(el('b2')!).width).toBe('120px');
  });

  it('keeps the mark through applyOps and a new load', () => {
    const { send, forced } = loaded();
    send({ type: 'forceState', id: 'b1', state: 'active' });
    send({
      type: 'applyOps',
      ops: [{ t: 'setProps', id: 'b1', patch: { label: 'changed' } }],
      docVersion: 1,
    });
    expect(forced()).toEqual([['b1', 'active']]);
    send({
      type: 'load',
      doc: docOf([frame('root', ['b1']), hoverable('b1')]),
      rootId: 'root',
      docVersion: 5,
      loadId: 2,
    });
    expect(forced()).toEqual([['b1', 'active']]);
  });

  it('clears when either the id or the state is null', () => {
    const { send, forced } = loaded();
    send({ type: 'forceState', id: 'b1', state: 'hover' });
    send({ type: 'forceState', id: 'b1', state: null });
    expect(forced()).toEqual([]);
    send({ type: 'forceState', id: 'b2', state: 'focus' });
    send({ type: 'forceState', id: null, state: 'hover' });
    expect(forced()).toEqual([]);
  });

  it('clears with null and ignores an id it does not draw, without an error', () => {
    const { send, forced, ofType } = loaded();
    send({ type: 'forceState', id: 'b2', state: 'focus' });
    send({ type: 'forceState', id: null, state: null });
    expect(forced()).toEqual([]);
    send({ type: 'forceState', id: 'ghost', state: 'hover' });
    expect(forced()).toEqual([]);
    send({ type: 'applyOps', ops: [{ t: 'remove', id: 'b1' }], docVersion: 1 });
    send({ type: 'forceState', id: 'b1', state: 'hover' });
    expect(forced()).toEqual([]);
    expect(ofType('error')).toEqual([]);
  });

  it('refuses an unknown state with error (message) and keeps the previous mark', () => {
    const { deliver, send, forced, ofType } = loaded();
    send({ type: 'forceState', id: 'b1', state: 'hover' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    deliver(message({ type: 'forceState', id: 'b2', state: 'pressed' } as never));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ofType('error')).toEqual([expect.objectContaining({ scope: 'message' })]);
    expect(forced()).toEqual([['b1', 'hover']]);
  });
});

describe('previewVariant', () => {
  /** Component Tag (t-root with a size axis: lg is 300 wide) shown as the root. */
  const loadedOriginal = () => {
    const ctx = setup();
    const doc = {
      ...docOf([
        frame('root'),
        {
          ...frame('t-root'),
          style: { width: 100 },
          variantStyles: { size: { lg: { width: 300 } } },
        },
      ]),
      components: {
        tag: {
          id: 'tag',
          name: 'Tag',
          root: 't-root',
          props: [],
          variants: [{ name: 'size', options: ['sm', 'lg'], default: 'sm' }],
        },
      },
    };
    ctx.send({ type: 'load', doc, rootId: 't-root', docVersion: 0, loadId: 1 });
    const width = () =>
      getComputedStyle(ctx.container.querySelector<HTMLElement>('[data-lc-id="t-root"]')!).width;
    return { ...ctx, width };
  };

  it('draws the original in the chosen option until null', () => {
    const { send, width } = loadedOriginal();
    expect(width()).toBe('100px');
    send({ type: 'previewVariant', choice: { size: 'lg' } });
    expect(width()).toBe('300px');
    send({ type: 'previewVariant', choice: null });
    expect(width()).toBe('100px');
  });

  it('keeps the preview through applyOps', () => {
    const { send, width } = loadedOriginal();
    send({ type: 'previewVariant', choice: { size: 'lg' } });
    send({
      type: 'applyOps',
      ops: [
        {
          t: 'setStyle',
          id: 't-root',
          variant: { axis: 'size', option: 'lg' },
          patch: { width: 250 },
        },
      ],
      docVersion: 1,
    });
    expect(width()).toBe('250px');
  });

  it('refuses a choice that is not a record of names, keeping the previous preview', () => {
    const { deliver, send, width, ofType } = loadedOriginal();
    send({ type: 'previewVariant', choice: { size: 'lg' } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    deliver(message({ type: 'previewVariant', choice: { size: 3 } } as never));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ofType('error')).toEqual([expect.objectContaining({ scope: 'message' })]);
    expect(width()).toBe('300px');
  });
});

describe('local instances', () => {
  const text = (id: string, value: string): CanvasNode => ({
    id,
    kind: 'text',
    text: value,
    props: {},
    layout: { mode: 'none' },
    style: {},
    children: [],
  });
  const instance = (id: string, props: CanvasNode['props'] = {}): CanvasNode => ({
    id,
    kind: 'instance',
    component: { source: 'local', id: 'card' },
    props,
    layout: { mode: 'none' },
    style: { width: 200 },
    children: [],
  });

  /** Page root with instances i1 and i2 (title overridden) of Card (c-root > c-title). */
  function loadedCards() {
    const harness = setup();
    const doc = {
      ...docOf([
        frame('root', ['i1', 'i2']),
        instance('i1'),
        instance('i2', { title: '둘째' }),
        frame('c-root', ['c-title']),
        text('c-title', '카드'),
      ]),
      components: {
        card: {
          id: 'card',
          name: 'Card',
          root: 'c-root',
          props: [{ name: 'title', target: { node: 'c-title', field: 'text' as const } }],
        },
      },
    };
    harness.send({ type: 'load', doc, rootId: 'root', docVersion: 1, loadId: 1 });
    return harness;
  }

  it('answers hitTest inside an instance with the instance id', () => {
    const { send, ofType, container } = loadedCards();
    const title = container.querySelector('[data-lc-id="i2"] .lc-c-title')!;
    expect(title.textContent).toBe('둘째');
    const card = title.parentElement!;
    const outer = container.querySelector('[data-lc-id="i2"]')!;
    const root = container.querySelector('[data-lc-id="root"]')!;
    document.elementsFromPoint = vi.fn(() => [title, card, outer, root, document.body]);
    send({ type: 'hitTest', requestId: 3, x: 10, y: 50 });
    expect(ofType('hit')).toEqual([
      expect.objectContaining({ requestId: 3, nodeIds: ['i2', 'root'] }),
    ]);
  });

  it('reports rects for the instances only, none for the nodes inside them', async () => {
    const { flushFrames, ofType } = loadedCards();
    await flushFrames();
    const rects = ofType('rects');
    expect(rects).toHaveLength(1);
    expect(Object.keys(rects[0]!.rects).sort()).toEqual(['i1', 'i2', 'root']);
    expect(rects[0]!.rects['i2']).toMatchObject({ width: 200 });
  });

  it('ignores startTextEdit on a local instance with a warning, ending the edit uncommitted', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { send, ofType } = loadedCards();
    send({ type: 'startTextEdit', id: 'i1' });
    expect(warn).toHaveBeenCalledWith(
      '[canvas-runtime] ignored startTextEdit on local instance i1',
    );
    expect(document.querySelector('[data-lc-text-edit]')).toBeNull();
    expect(ofType('textEditEnd')).toEqual([
      expect.objectContaining({ id: 'i1', text: '', committed: false }),
    ]);
  });
});

describe('hitTest', () => {
  it('maps an inner element without data-lc-id to its node, each id once', () => {
    document.body.innerHTML =
      '<div data-lc-id="outer"><button data-lc-id="inner"><span id="label">x</span></button></div>';
    const label = document.getElementById('label')!;
    const inner = document.querySelector('[data-lc-id="inner"]')!;
    const outer = document.querySelector('[data-lc-id="outer"]')!;
    document.elementsFromPoint = () => [label, inner, outer, document.body];
    expect(hitTest(document, 1, 1)).toEqual(['inner', 'outer']);
  });

  it('is empty over a point with no node', () => {
    document.elementsFromPoint = () => [document.body];
    expect(hitTest(document, 0, 0)).toEqual([]);
  });

  it('is empty when the document cannot hit-test', () => {
    const fake = {} as Document;
    expect(hitTest(fake, 0, 0)).toEqual([]);
  });
});

describe('in-place text editing', () => {
  const textNode = (id: string, value: string): CanvasNode => ({
    id,
    kind: 'text',
    text: value,
    props: {},
    layout: { mode: 'none' },
    style: {},
    children: [],
  });

  function loaded() {
    const harness = setup();
    harness.send({
      type: 'load',
      doc: docOf([frame('root', ['t1', 'b1']), textNode('t1', 'Hello'), button('b1', 'Go')]),
      rootId: 'root',
      docVersion: 1,
      loadId: 1,
    });
    const copy = () => document.querySelector<HTMLElement>('[data-lc-text-edit]');
    const key = (init: KeyboardEventInit) =>
      act(() => {
        copy()?.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
        );
      });
    return { ...harness, copy, key };
  }

  it('lays a focused editable copy over a text node, hides the original by a rule, and commits on Enter', () => {
    const { send, copy, key, container, ofType } = loaded();
    const original = container.querySelector<HTMLElement>('[data-lc-id="t1"]')!;
    send({ type: 'startTextEdit', id: 't1' });

    expect(copy()?.textContent).toBe('Hello');
    expect(document.activeElement).toBe(copy());
    expect(copy()?.getAttribute('aria-multiline')).toBe('true');
    // The React-rendered element is untouched: hidden by a stylesheet rule only.
    expect(original.getAttribute('style')).toBeNull();
    expect(document.head.textContent).toContain('[data-lc-id="t1"]{visibility:hidden !important}');

    copy()!.textContent = 'Bye';
    key({ key: 'Enter' });
    expect(ofType('textEditEnd')).toEqual([
      expect.objectContaining({ id: 't1', text: 'Bye', committed: true }),
    ]);
    expect(copy()).toBeNull();
    expect(document.head.textContent).not.toContain('visibility:hidden');
  });

  it('edits a component label, single line: Shift+Enter commits too; Escape cancels', () => {
    const { send, copy, key, ofType } = loaded();
    send({ type: 'startTextEdit', id: 'b1' });
    expect(copy()?.textContent).toBe('Go');
    expect(copy()?.getAttribute('aria-multiline')).toBe('false');
    key({ key: 'Enter', shiftKey: true });
    expect(ofType('textEditEnd').at(-1)).toMatchObject({ id: 'b1', text: 'Go', committed: true });

    send({ type: 'startTextEdit', id: 'b1' });
    copy()!.textContent = 'thrown away';
    key({ key: 'Escape' });
    expect(ofType('textEditEnd').at(-1)).toMatchObject({ id: 'b1', committed: false });
  });

  it('ignores Enter during IME composition and commits on blur', () => {
    const { send, copy, key, ofType } = loaded();
    send({ type: 'startTextEdit', id: 't1' });
    key({ key: 'Enter', isComposing: true });
    expect(ofType('textEditEnd')).toHaveLength(0);
    copy()!.textContent = '안녕';
    act(() => copy()!.blur());
    expect(ofType('textEditEnd')).toEqual([
      expect.objectContaining({ id: 't1', text: '안녕', committed: true }),
    ]);
  });

  it('ends without committing when the node is removed, cancelled, or cannot be edited', () => {
    const { send, copy, ofType } = loaded();
    send({ type: 'startTextEdit', id: 't1' });
    send({ type: 'applyOps', ops: [{ t: 'remove', id: 't1' }], docVersion: 2 });
    expect(ofType('textEditEnd').at(-1)).toMatchObject({ id: 't1', committed: false });
    expect(copy()).toBeNull();

    send({ type: 'startTextEdit', id: 'b1' });
    send({ type: 'cancelTextEdit' });
    expect(ofType('textEditEnd').at(-1)).toMatchObject({ id: 'b1', committed: false });

    send({ type: 'startTextEdit', id: 'root' });
    send({ type: 'startTextEdit', id: 'missing' });
    expect(ofType('textEditEnd').slice(-2)).toEqual([
      expect.objectContaining({ id: 'root', text: '', committed: false }),
      expect.objectContaining({ id: 'missing', text: '', committed: false }),
    ]);
    expect(copy()).toBeNull();
  });

  it('caps the sent text at 10000 characters', () => {
    const { send, copy, key, ofType } = loaded();
    send({ type: 'startTextEdit', id: 't1' });
    copy()!.textContent = 'x'.repeat(10050);
    key({ key: 'Enter' });
    expect(ofType('textEditEnd').at(-1)?.text).toHaveLength(10000);
  });
});

describe('loadPacks', () => {
  const ALPHA_CODE = 'alpha pack code';

  function AlphaProvider({ theme, children }: { theme?: unknown; children?: React.ReactNode }) {
    return (
      <div data-alpha-provider="" data-theme={JSON.stringify(theme ?? null)}>
        {children}
      </div>
    );
  }
  const AlphaCard = ({ title }: { title?: string }) => <span data-alpha-card="">{title}</span>;

  const alphaModule = {
    linklyExports: {
      'alpha-lib#AlphaCard': AlphaCard,
      'alpha-lib#AlphaProvider': AlphaProvider,
      'alpha-lib#createAlphaTheme': (theme: object) => ({ made: theme }),
    },
  };

  const alphaData = {
    id: 'alpha',
    version: '1.0.0',
    components: [
      {
        component: null,
        manifest: {
          name: 'AlphaCard',
          category: '알파',
          importPath: 'alpha-lib',
          props: { title: { type: 'text', default: '카드' } },
          style: { target: 'wrapper' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: false,
        },
      },
    ],
    providers: [{ importPath: 'alpha-lib', exportName: 'AlphaProvider', themeProp: 'theme' }],
    dependencies: { 'alpha-lib': '1.0.0' },
    theme: {
      factory: { importPath: 'alpha-lib', exportName: 'createAlphaTheme' },
      map: { primary: { token: 'color.primary', type: 'color' } },
    },
  };

  const card = (id: string): CanvasNode => ({
    id,
    kind: 'instance',
    component: { source: 'pack', pack: 'alpha', name: 'AlphaCard' },
    props: { title: '알파' },
    layout: { mode: 'none' },
    style: {},
    children: [],
  });

  const alphaFiles = async (code = ALPHA_CODE) => ({
    id: 'alpha',
    ref: {
      version: '1.0.0',
      adapter: '1.0.0',
      sha256: await sha256Hex(new TextEncoder().encode(ALPHA_CODE)),
    },
    code,
    data: alphaData,
  });

  const importCode = vi.fn(async (code: string) => {
    if (code !== ALPHA_CODE) throw new Error('unknown code');
    return alphaModule;
  });

  const loadDoc = (
    send: (body: EditorMessageBody) => void,
    tokens: Record<string, unknown> = { 'color.primary': { type: 'color', value: '#ff0000' } },
  ) =>
    send({
      type: 'load',
      doc: { ...docOf([frame('root', ['c1']), card('c1')]), tokens } as never,
      rootId: 'root',
      docVersion: 0,
      loadId: 1,
    });

  /** Waits (inside act) until the runtime has answered `count` loadPacks. */
  const answered = async (ofType: ReturnType<typeof setup>['ofType'], count: number) => {
    await act(async () => {
      await vi.waitFor(() => expect(ofType('packsLoaded')).toHaveLength(count));
    });
    return ofType('packsLoaded')[count - 1]!;
  };

  beforeEach(() => {
    importCode.mockClear();
  });

  it('loads a pack, answers with its palette, and draws it inside its themed Provider', async () => {
    const { send, ofType, container } = setup({ packs: { importCode } });
    loadDoc(send);
    expect(container.textContent).toContain('없는 컴포넌트: alpha/AlphaCard');
    send({ type: 'loadPacks', packs: [await alphaFiles()] });
    const reply = await answered(ofType, 1);
    expect(reply).toMatchObject({ loaded: ['alpha'], failed: [], nonce: NONCE });
    const names = reply.palette.map((entry) => `${entry.pack}/${entry.name}`);
    expect(names).toContain('alpha/AlphaCard');
    expect(names).toContain('@linkly/ui-kit/Button');
    const provider = container.querySelector('[data-alpha-provider]');
    expect(provider?.querySelector('[data-alpha-card]')?.textContent).toBe('알파');
    expect(JSON.parse(provider!.getAttribute('data-theme')!)).toEqual({
      made: { primary: '#ff0000' },
    });
    expect(ofType('ready')).toHaveLength(1);
  });

  it('builds the theme again when a token changes', async () => {
    const { send, ofType, container } = setup({ packs: { importCode } });
    loadDoc(send);
    send({ type: 'loadPacks', packs: [await alphaFiles()] });
    await answered(ofType, 1);
    send({
      type: 'applyOps',
      ops: [{ t: 'setToken', name: 'color.primary', value: { type: 'color', value: '#00ff00' } }],
      docVersion: 1,
    });
    const theme = container.querySelector('[data-alpha-provider]')?.getAttribute('data-theme');
    expect(JSON.parse(theme!)).toEqual({ made: { primary: '#00ff00' } });
  });

  it('keeps the pack variables at the token values: on load, on a token change, on unload', async () => {
    const { send, ofType } = setup({ packs: { importCode } });
    const vars = () =>
      document.head.querySelector('style[data-lc-pack-vars="alpha"]')?.textContent ?? null;
    loadDoc(send);
    const files = await alphaFiles();
    const cssVars = { '--alpha': { token: 'color.primary', type: 'color' } };
    send({ type: 'loadPacks', packs: [{ ...files, data: { ...alphaData, cssVars } }] });
    await answered(ofType, 1);
    expect(vars()).toContain('--alpha: #ff0000;');
    send({
      type: 'applyOps',
      ops: [{ t: 'setToken', name: 'color.primary', value: { type: 'color', value: '#00ff00' } }],
      docVersion: 1,
    });
    expect(vars()).toContain('--alpha: #00ff00;');
    loadDoc(send, { 'color.primary': { type: 'color', value: '#0000ff' } });
    expect(vars()).toContain('--alpha: #0000ff;');
    send({ type: 'loadPacks', packs: [] });
    await answered(ofType, 2);
    expect(vars()).toBeNull();
  });

  it('draws the Provider without a theme when it cannot be built, reporting it once', async () => {
    const { send, ofType, container } = setup({ packs: { importCode } });
    // A number token where the theme takes a color: buildTheme throws.
    loadDoc(send, { 'color.primary': { type: 'number', value: 4, unit: 'px' } });
    send({ type: 'loadPacks', packs: [await alphaFiles()] });
    await answered(ofType, 1);
    const provider = container.querySelector('[data-alpha-provider]');
    expect(provider?.getAttribute('data-theme')).toBe('null');
    expect(provider?.querySelector('[data-alpha-card]')).not.toBeNull();
    send({ type: 'setRoot', rootId: 'root' });
    const errors = ofType('error').filter((error) => error.scope === 'pack');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('pack alpha');
  });

  it('refuses a pack whose code differs from its hash, without running it', async () => {
    const { send, ofType, container } = setup({ packs: { importCode } });
    loadDoc(send);
    send({ type: 'loadPacks', packs: [await alphaFiles('tampered code')] });
    const reply = await answered(ofType, 1);
    expect(reply.loaded).toEqual([]);
    expect(reply.failed).toEqual([
      { id: 'alpha', code: 'HASH_MISMATCH', message: expect.any(String) },
    ]);
    expect(importCode).not.toHaveBeenCalled();
    expect(reply.palette.some((entry) => entry.pack === 'alpha')).toBe(false);
    expect(container.querySelector('[data-alpha-provider]')).toBeNull();
  });

  it('removes every pack for an empty list, back to the ui-kit palette', async () => {
    const { send, ofType, container } = setup({ packs: { importCode } });
    loadDoc(send);
    send({ type: 'loadPacks', packs: [await alphaFiles()] });
    await answered(ofType, 1);
    send({ type: 'loadPacks', packs: [] });
    const reply = await answered(ofType, 2);
    expect(reply).toMatchObject({ loaded: [], failed: [] });
    expect(reply.palette.every((entry) => entry.pack === '@linkly/ui-kit')).toBe(true);
    expect(container.querySelector('[data-alpha-provider]')).toBeNull();
    expect(container.textContent).toContain('없는 컴포넌트: alpha/AlphaCard');
  });

  it('answers a loadPacks naming one id twice with error (message), loading nothing', async () => {
    const { send, ofType } = setup({ packs: { importCode } });
    const files = await alphaFiles();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    send({ type: 'loadPacks', packs: [files, files] });
    expect(ofType('error')).toEqual([expect.objectContaining({ scope: 'message' })]);
    expect(ofType('packsLoaded')).toEqual([]);
    expect(importCode).not.toHaveBeenCalled();
  });
});
