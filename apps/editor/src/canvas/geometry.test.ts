import type { Rect } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, Layout, NodeId } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { buildParentIndex } from '../store/parentIndex';
import { frame, text } from '../store/testDocument';
import {
  computeInsertionIndex,
  computeResize,
  computeSnap,
  findDropContainer,
  hitTestRects,
  insertionLine,
  marqueeSelection,
  RESIZE_HANDLES,
  type ResizeHandle,
} from './geometry';

const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/**
 * root (0,0 1000×1000) ─┬─ a (0,0 400×400) ── a1 (10,10 100×100)
 *                       └─ b (200,0 400×400)   ← overlaps a, later sibling
 */
function setup(meta: Partial<Record<NodeId, { locked?: boolean; hidden?: boolean }>> = {}) {
  const doc: CanvasDocument = {
    schemaVersion: 1,
    pages: { p: { id: 'p', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['a', 'b'] }),
      a: frame('a', { children: ['a1'], ...(meta['a'] && { meta: meta['a'] }) }),
      a1: { ...text('a1', 'A1'), ...(meta['a1'] && { meta: meta['a1'] }) },
      b: frame('b', { ...(meta['b'] && { meta: meta['b'] }) }),
    },
    components: {},
    tokens: {},
  };
  const index = buildParentIndex(doc);
  const getParent = (id: NodeId) => index.get(id);
  const rects: Record<NodeId, Rect> = {
    root: r(0, 0, 1000, 1000),
    a: r(0, 0, 400, 400),
    a1: r(10, 10, 100, 100),
    b: r(200, 0, 400, 400),
  };
  return { doc, getParent, rects };
}

describe('hitTestRects', () => {
  it('returns the deepest node under the point', () => {
    const { doc, getParent, rects } = setup();
    expect(hitTestRects(doc, 'root', rects, { x: 50, y: 50 }, getParent)).toBe('a1');
    expect(hitTestRects(doc, 'root', rects, { x: 150, y: 300 }, getParent)).toBe('a');
  });

  it('prefers the later sibling where two overlap', () => {
    const { doc, getParent, rects } = setup();
    expect(hitTestRects(doc, 'root', rects, { x: 300, y: 300 }, getParent)).toBe('b');
  });

  it('gives the nearest unlocked ancestor for a locked node and its subtree', () => {
    const lockedLeaf = setup({ a1: { locked: true } });
    expect(
      hitTestRects(
        lockedLeaf.doc,
        'root',
        lockedLeaf.rects,
        { x: 50, y: 50 },
        lockedLeaf.getParent,
      ),
    ).toBe('a');
    // a is locked: a and a1 are skipped, and the next ancestor is the page root → null.
    const lockedParent = setup({ a: { locked: true } });
    expect(
      hitTestRects(
        lockedParent.doc,
        'root',
        lockedParent.rects,
        { x: 50, y: 50 },
        lockedParent.getParent,
      ),
    ).toBeNull();
  });

  it('skips hidden nodes and nodes without a rect', () => {
    const hidden = setup({ b: { hidden: true } });
    expect(
      hitTestRects(hidden.doc, 'root', hidden.rects, { x: 300, y: 300 }, hidden.getParent),
    ).toBe('a');
    const { doc, getParent, rects } = setup();
    delete rects['a1'];
    expect(hitTestRects(doc, 'root', rects, { x: 50, y: 50 }, getParent)).toBe('a');
  });

  it('returns null over the page root only and outside everything', () => {
    const { doc, getParent, rects } = setup();
    expect(hitTestRects(doc, 'root', rects, { x: 900, y: 900 }, getParent)).toBeNull();
    expect(hitTestRects(doc, 'root', rects, { x: -5, y: -5 }, getParent)).toBeNull();
    expect(hitTestRects(doc, 'root', {}, { x: 50, y: 50 }, getParent)).toBeNull();
  });
});

describe('findDropContainer and marqueeSelection', () => {
  it('finds the deepest unlocked container, else the root', () => {
    const { doc, getParent, rects } = setup();
    // a1 is a text node (layout none): its container a takes the drop.
    expect(findDropContainer(doc, 'root', rects, { x: 50, y: 50 }, getParent)).toBe('a');
    expect(findDropContainer(doc, 'root', rects, { x: 900, y: 900 }, getParent)).toBe('root');
    const locked = setup({ b: { locked: true } });
    expect(
      findDropContainer(locked.doc, 'root', locked.rects, { x: 500, y: 50 }, locked.getParent),
    ).toBe('root');
  });

  it('selects the touched children that are neither locked nor hidden', () => {
    const { doc, getParent, rects } = setup({ b: { locked: true } });
    expect(marqueeSelection(doc, 'root', rects, r(150, 150, 100, 100), getParent)).toEqual(['a']);
    expect(marqueeSelection(doc, 'root', rects, r(700, 700, 10, 10), getParent)).toEqual([]);
    expect(marqueeSelection(doc, 'missing', rects, r(0, 0, 10, 10), getParent)).toEqual([]);
  });
});

const column: Layout = {
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'start',
  justify: 'start',
  wrap: false,
};
const row: Layout = { ...column, direction: 'row' };
const grid: Layout = { mode: 'grid', columns: 'repeat(2, 1fr)', rowGap: 0, columnGap: 0 };

describe('computeInsertionIndex', () => {
  const stacked = [r(0, 0, 100, 20), r(0, 20, 100, 20), r(0, 40, 100, 20)];

  it('compares the point with child centres on the main axis of a column', () => {
    expect(computeInsertionIndex(column, stacked, { x: 50, y: 5 })).toBe(0);
    expect(computeInsertionIndex(column, stacked, { x: 50, y: 39 })).toBe(2);
    expect(computeInsertionIndex(column, stacked, { x: 50, y: 41 })).toBe(2);
    expect(computeInsertionIndex(column, stacked, { x: 50, y: 99 })).toBe(3);
  });

  it('puts a point exactly on a child centre after that child', () => {
    // stacked[1] centre y = 30; cells[0] centre (25, 25).
    expect(computeInsertionIndex(column, stacked, { x: 50, y: 30 })).toBe(2);
    const cells = [r(0, 0, 50, 50), r(50, 0, 50, 50)];
    expect(computeInsertionIndex(grid, cells, { x: 25, y: 25 })).toBe(1);
  });

  it('uses x in a row', () => {
    const inRow = [r(0, 0, 20, 20), r(20, 0, 20, 20)];
    expect(computeInsertionIndex(row, inRow, { x: 25, y: 300 })).toBe(1);
    expect(computeInsertionIndex(row, inRow, { x: 35, y: 0 })).toBe(2);
  });

  it('goes before or after the nearest child in a wrapping row and in a grid', () => {
    const cells = [r(0, 0, 50, 50), r(50, 0, 50, 50), r(0, 50, 50, 50), r(50, 50, 50, 50)];
    expect(computeInsertionIndex(grid, cells, { x: 60, y: 60 })).toBe(3);
    expect(computeInsertionIndex(grid, cells, { x: 90, y: 60 })).toBe(4);
    expect(computeInsertionIndex({ ...row, wrap: true }, cells, { x: 10, y: 90 })).toBe(2);
    expect(computeInsertionIndex({ ...column, wrap: true }, cells, { x: 10, y: 40 })).toBe(1);
  });

  it('is 0 for a container without children and skips undrawn ones', () => {
    expect(computeInsertionIndex(column, [], { x: 0, y: 0 })).toBe(0);
    expect(computeInsertionIndex(grid, [], { x: 10, y: 10 })).toBe(0);
    expect(computeInsertionIndex(column, [undefined, r(0, 0, 10, 10)], { x: 0, y: 1 })).toBe(1);
    expect(computeInsertionIndex(grid, [undefined], { x: 0, y: 1 })).toBe(1);
  });

  it('draws the insertion line between the children it falls between', () => {
    expect(insertionLine(column, r(0, 0, 100, 60), stacked, 1)).toEqual({
      x1: 0,
      y1: 20,
      x2: 100,
      y2: 20,
    });
    expect(insertionLine(column, r(0, 0, 100, 60), [], 0)).toEqual({
      x1: 0,
      y1: 4,
      x2: 100,
      y2: 4,
    });
  });
});

describe('computeSnap', () => {
  const sibling = r(100, 100, 100, 50);

  it('snaps an edge within the threshold and reports a guide', () => {
    const result = computeSnap(r(203, 300, 40, 40), [sibling], 4);
    expect(result.dx).toBe(-3); // left edge 203 → sibling's right edge 200
    expect(result.dy).toBe(0);
    expect(result.guides).toEqual([{ axis: 'x', at: 200, from: 100, to: 340 }]);
  });

  it('snaps at exactly the threshold', () => {
    const result = computeSnap(r(204, 300, 40, 40), [sibling], 4);
    expect(result.dx).toBe(-4);
    expect(result.guides).toEqual([{ axis: 'x', at: 200, from: 100, to: 340 }]);
  });

  it('does not snap beyond the threshold', () => {
    expect(computeSnap(r(205, 300, 40, 40), [sibling], 4)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('aligns centres on both axes', () => {
    // moving centre (152, 127) → sibling centre (150, 125)
    const result = computeSnap(r(132, 117, 40, 20), [sibling], 4);
    expect(result.dx).toBe(-2);
    expect(result.dy).toBe(-2);
    expect(result.guides.map((g) => [g.axis, g.at])).toEqual([
      ['x', 150],
      ['y', 125],
    ]);
  });

  it('leaves the rect as it is without siblings', () => {
    expect(computeSnap(r(1, 2, 3, 4), [], 4)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe('computeResize', () => {
  const start = r(100, 100, 200, 100);
  const options = { keepAspect: false, min: 1 };

  it.each<[ResizeHandle, Rect]>([
    ['n', r(100, 90, 200, 110)],
    ['ne', r(100, 90, 210, 110)],
    ['e', r(100, 100, 210, 100)],
    ['se', r(100, 100, 210, 110)],
    ['s', r(100, 100, 200, 110)],
    ['sw', r(110, 100, 190, 110)],
    ['w', r(110, 100, 190, 100)],
    ['nw', r(110, 90, 190, 110)],
  ])('drags %s by (10, −10 or +10) keeping the opposite side', (handle, expected) => {
    const delta = { x: 10, y: handle.includes('n') ? -10 : 10 };
    expect(computeResize(start, handle, delta, options)).toEqual(expected);
  });

  it('keeps the opposite edge for every handle', () => {
    for (const handle of RESIZE_HANDLES) {
      const result = computeResize(start, handle, { x: 37, y: -23 }, options);
      if (handle.includes('w')) expect(result.x + result.width).toBe(300);
      else expect(result.x).toBe(100);
      if (handle.includes('n')) expect(result.y + result.height).toBe(200);
      else expect(result.y).toBe(100);
    }
  });

  it('keeps the aspect ratio with keepAspect', () => {
    expect(computeResize(start, 'se', { x: 100, y: 0 }, { keepAspect: true, min: 1 })).toEqual(
      r(100, 100, 300, 150),
    );
    expect(computeResize(start, 'e', { x: -100, y: 0 }, { keepAspect: true, min: 1 })).toEqual(
      r(100, 100, 100, 50),
    );
    expect(computeResize(start, 'nw', { x: 0, y: -50 }, { keepAspect: true, min: 1 })).toEqual(
      r(0, 50, 300, 150),
    );
  });

  it('never goes below the minimum, even when dragged past the opposite edge', () => {
    expect(computeResize(start, 'e', { x: -500, y: 0 }, options)).toEqual(r(100, 100, 1, 100));
    expect(computeResize(start, 'nw', { x: 500, y: 500 }, options)).toEqual(r(299, 199, 1, 1));
    expect(computeResize(start, 'se', { x: -500, y: -500 }, { keepAspect: true, min: 1 })).toEqual(
      r(100, 100, 2, 1),
    );
  });

  it('rounds width and height to whole px', () => {
    expect(computeResize(start, 'se', { x: 0.4, y: 0.6 }, options)).toEqual(r(100, 100, 200, 101));
  });
});
