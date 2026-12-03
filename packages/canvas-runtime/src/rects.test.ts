// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRectReporter, type RectReport, type RectReporter } from './rects';

// jsdom has no layout: each element's box comes from data-x/-y/-w/-h.
const box = (el: Element) =>
  new DOMRect(
    Number(el.getAttribute('data-x') ?? 0),
    Number(el.getAttribute('data-y') ?? 0),
    Number(el.getAttribute('data-w') ?? 0),
    Number(el.getAttribute('data-h') ?? 0),
  );

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed = new Set<Element>();
  constructor(readonly callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
}

let frames: FrameRequestCallback[] = [];
let reporter: RectReporter | null = null;

beforeEach(() => {
  frames = [];
  FakeResizeObserver.instances = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames[id - 1] = () => undefined;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return box(this);
  });
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  reporter?.dispose();
  reporter = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(html: string) {
  const container = document.createElement('div');
  container.innerHTML = html;
  document.body.append(container);
  const sent: RectReport[] = [];
  reporter = createRectReporter({ win: window, container, send: (r) => sent.push(r) });
  const flush = async () => {
    await Promise.resolve(); // MutationObserver callbacks are microtasks
    const pending = frames;
    frames = [];
    for (const cb of pending) cb(0);
  };
  const el = (id: string) => container.querySelector(`[data-lc-id="${id}"]`)!;
  return { container, sent, flush, el, reporter };
}

const NODES =
  '<div data-lc-id="a" data-w="100" data-h="20"></div>' +
  '<div data-lc-id="b" data-y="20" data-w="100" data-h="20"></div>' +
  '<div data-lc-id="c" data-y="40" data-w="100" data-h="20"></div>';

describe('createRectReporter', () => {
  it('sends every rect with full: true on request, in document coordinates', async () => {
    const { sent, flush, reporter } = setup(NODES);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(100);
    reporter.requestFull();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      full: true,
      rects: {
        a: { x: 0, y: 100, width: 100, height: 20 },
        b: { x: 0, y: 120, width: 100, height: 20 },
        c: { x: 0, y: 140, width: 100, height: 20 },
      },
      removed: [],
      contentHeight: 160,
    });
  });

  it('batches many changes in one frame into one report holding only what changed', async () => {
    const { sent, flush, el, reporter } = setup(NODES);
    reporter.requestFull();
    await flush();

    el('a').setAttribute('data-w', '150');
    el('a').setAttribute('data-w', '180');
    el('c').setAttribute('data-h', '30');
    FakeResizeObserver.instances[0]!.callback();
    await Promise.resolve();
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(2);
    await flush();

    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({
      full: false,
      rects: {
        a: { x: 0, y: 0, width: 180, height: 20 },
        c: { x: 0, y: 40, width: 100, height: 30 },
      },
      removed: [],
      contentHeight: 70,
    });
  });

  it('sends nothing when a mutation changed no rect and no height', async () => {
    const { sent, flush, el, reporter } = setup(NODES);
    reporter.requestFull();
    await flush();
    el('a').setAttribute('title', 'hello');
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('lists removed nodes and keeps only the first element of a repeated id', async () => {
    const { sent, flush, el, container, reporter } = setup(
      NODES + '<div data-lc-id="a" data-y="500" data-w="1" data-h="1"></div>',
    );
    reporter.requestFull();
    await flush();
    expect(sent[0]?.rects['a']).toEqual({ x: 0, y: 0, width: 100, height: 20 });

    el('b').remove();
    container.querySelectorAll('[data-lc-id="a"]').forEach((n) => n.remove());
    await flush();
    expect(sent[1]).toMatchObject({ full: false, rects: {}, removed: ['a', 'b'] });
  });

  it('observes the size of every node element and drops ones that left', async () => {
    const { flush, el, reporter } = setup(NODES);
    reporter.requestFull();
    await flush();
    const observer = FakeResizeObserver.instances[0]!;
    expect([...observer.observed]).toEqual([el('a'), el('b'), el('c')]);
    el('b').remove();
    await flush();
    expect(observer.observed.size).toBe(2);
  });

  it('reports a container with no nodes as an empty full report', async () => {
    const { sent, flush, reporter } = setup('');
    reporter.requestFull();
    await flush();
    expect(sent).toEqual([{ full: true, rects: {}, removed: [], contentHeight: 0 }]);
  });

  it('works without ResizeObserver and stops after dispose', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { sent, flush, el, reporter } = setup(NODES);
    reporter.requestFull();
    reporter.dispose();
    el('a').setAttribute('data-w', '1');
    await flush();
    expect(sent).toEqual([]);
  });
});
