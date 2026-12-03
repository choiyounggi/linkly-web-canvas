import type { NodeId } from '@linkly/ir';
import type { Rect } from './protocol';

export interface RectReport {
  full: boolean;
  rects: Record<NodeId, Rect>;
  removed: NodeId[];
  contentHeight: number;
}

export interface RectReporterOptions {
  /** The runtime's window: animation frames, observers, scroll offsets. */
  win: Window & typeof globalThis;
  /** The element the canvas is rendered into; its bottom is part of contentHeight. */
  container: HTMLElement;
  send: (report: RectReport) => void;
}

export interface RectReporter {
  /** The next report sends every rect with `full: true`. */
  requestFull(): void;
  dispose(): void;
}

const NODE_SELECTOR = '[data-lc-id]';

const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * Reports where every `[data-lc-id]` element is. Resizes (ResizeObserver),
 * DOM and style changes (MutationObserver) and window resizes are batched into
 * one report per animation frame, holding only the nodes that moved or
 * resized; nothing is sent when nothing changed.
 */
export function createRectReporter({ win, container, send }: RectReporterOptions): RectReporter {
  let last = new Map<NodeId, Rect>();
  let lastHeight = -1;
  let full = false;
  let frame: number | null = null;
  const observed = new Set<Element>();

  const schedule = (): void => {
    frame ??= win.requestAnimationFrame(flush);
  };

  const resizeObserver =
    typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(schedule) : null;
  const mutationObserver = new win.MutationObserver(schedule);
  // The <style> the renderer rewrites lives inside the container too.
  mutationObserver.observe(container, {
    childList: true,
    attributes: true,
    characterData: true,
    subtree: true,
  });
  win.addEventListener('resize', schedule);

  /** The first element per id, in document order. */
  function measure(): Map<NodeId, { element: Element; rect: Rect }> {
    const found = new Map<NodeId, { element: Element; rect: Rect }>();
    for (const element of container.querySelectorAll(NODE_SELECTOR)) {
      const id = element.getAttribute('data-lc-id');
      if (id === null || id === '' || found.has(id)) continue;
      const box = element.getBoundingClientRect();
      found.set(id, {
        element,
        rect: {
          x: box.left + win.scrollX,
          y: box.top + win.scrollY,
          width: box.width,
          height: box.height,
        },
      });
    }
    return found;
  }

  function observeOnly(elements: Set<Element>): void {
    if (resizeObserver === null) return;
    for (const element of observed) {
      if (!elements.has(element)) {
        resizeObserver.unobserve(element);
        observed.delete(element);
      }
    }
    for (const element of elements) {
      if (!observed.has(element)) {
        resizeObserver.observe(element);
        observed.add(element);
      }
    }
  }

  function flush(): void {
    frame = null;
    const measured = measure();
    const now = new Map([...measured].map(([id, { rect }]) => [id, rect]));
    const box = container.getBoundingClientRect();
    let contentHeight = Math.max(0, box.bottom + win.scrollY);
    for (const rect of now.values()) contentHeight = Math.max(contentHeight, rect.y + rect.height);
    contentHeight = Math.ceil(contentHeight);
    observeOnly(new Set([...measured.values()].map(({ element }) => element)));

    let report: RectReport;
    if (full) {
      report = { full: true, rects: Object.fromEntries(now), removed: [], contentHeight };
    } else {
      const rects: Record<NodeId, Rect> = {};
      for (const [id, rect] of now) {
        const before = last.get(id);
        if (before === undefined || !sameRect(before, rect)) rects[id] = rect;
      }
      const removed = [...last.keys()].filter((id) => !now.has(id));
      const changed = Object.keys(rects).length > 0 || removed.length > 0;
      if (!changed && contentHeight === lastHeight) return;
      report = { full: false, rects, removed, contentHeight };
    }
    full = false;
    last = now;
    lastHeight = contentHeight;
    send(report);
  }

  return {
    requestFull() {
      full = true;
      schedule();
    },
    dispose() {
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      observed.clear();
      win.removeEventListener('resize', schedule);
    },
  };
}
