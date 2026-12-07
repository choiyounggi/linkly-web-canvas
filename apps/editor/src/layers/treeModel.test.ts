import { applyOp, type CanvasDocument, type NodeId } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { createEditorStore } from '../store';
import { smallDocument, text, wideDocument } from '../store/testDocument';
import {
  computeLayerDrop,
  flattenTree,
  ROW_HEIGHT,
  visibleRange,
  type LayerDrop,
} from './treeModel';

const NO_COLLAPSE = new Set<NodeId>();

/**
 * smallDocument, all expanded:   y 0–28 a · 28–56 a1 · 56–84 b · 84–112 label
 * a and b are stacks; a1 and label are text (layout none).
 */
const setup = (doc: CanvasDocument = smallDocument()) => {
  const store = createEditorStore({ doc });
  const rows = flattenTree(doc, 'root', NO_COLLAPSE);
  const options = {
    getParent: store.getState().getParent,
    canContain: (id: NodeId) => doc.nodes[id]?.layout.mode !== 'none',
  };
  const drop = (dragged: NodeId, y: number) => computeLayerDrop(rows, dragged, y, options);
  /** Applies the drop as the panel would and returns `parent`'s children afterwards. */
  const childrenAfter = (result: LayerDrop, dragged: NodeId, parent: NodeId) => {
    if (result.kind !== 'move') throw new Error(`expected a move, got ${result.kind}`);
    const next = applyOp(doc, {
      t: 'move',
      id: dragged,
      parent: result.parent,
      index: result.index,
    }).doc;
    return next.nodes[parent]?.children;
  };
  return { doc, rows, drop, childrenAfter };
};

describe('flattenTree', () => {
  it('lists the root children depth first with their depth, parent and index', () => {
    const rows = flattenTree(smallDocument(), 'root', NO_COLLAPSE);
    expect(rows.map((row) => [row.id, row.depth, row.parentId, row.index])).toEqual([
      ['a', 0, 'root', 0],
      ['a1', 1, 'a', 0],
      ['b', 0, 'root', 1],
      ['label', 0, 'root', 2],
    ]);
    expect(rows[0]).toMatchObject({ childCount: 1, expanded: true, siblingCount: 3 });
    expect(rows[2]).toMatchObject({ childCount: 0, expanded: false });
  });

  it('leaves out the descendants of collapsed nodes', () => {
    const rows = flattenTree(smallDocument(), 'root', new Set(['a']));
    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'label']);
    expect(rows[0]?.expanded).toBe(false);
  });

  it('returns no rows for an unknown root or a root without children', () => {
    expect(flattenTree(smallDocument(), 'missing', NO_COLLAPSE)).toEqual([]);
    const doc = smallDocument();
    doc.nodes.root = { ...doc.nodes.root!, children: [] };
    expect(flattenTree(doc, 'root', NO_COLLAPSE)).toEqual([]);
  });

  it('skips missing children and stops at a parent cycle instead of hanging', () => {
    const doc = smallDocument();
    doc.nodes.root = { ...doc.nodes.root!, children: ['a', 'ghost', 'b'] };
    doc.nodes.a1 = { ...text('a1', 'A1'), children: ['a'] };
    const rows = flattenTree(doc, 'root', NO_COLLAPSE);
    expect(rows.map((row) => row.id)).toEqual(['a', 'a1', 'b']);
  });

  it('flattens 1000 nodes without recursion limits', () => {
    const rows = flattenTree(wideDocument(50, 19), 'root', NO_COLLAPSE);
    expect(rows).toHaveLength(1000);
    expect(rows.at(-1)).toMatchObject({ id: 'g49_l18', depth: 1, parentId: 'g49' });
  });
});

describe('computeLayerDrop', () => {
  it('moves a node down within its parent with the index counted after it leaves', () => {
    const { drop, childrenAfter } = setup();
    // Bottom half of label (text, no inside zone) → after label.
    const result = drop('a', 84 + 20);
    expect(result).toMatchObject({ kind: 'move', parent: 'root', index: 2 });
    expect(childrenAfter(result, 'a', 'root')).toEqual(['b', 'label', 'a']);
  });

  it('moves a node up before the first row', () => {
    const { drop, childrenAfter } = setup();
    const result = drop('label', 2);
    expect(result).toMatchObject({
      kind: 'move',
      parent: 'root',
      index: 0,
      marker: { kind: 'line', top: 0, depth: 0 },
    });
    expect(childrenAfter(result, 'label', 'root')).toEqual(['label', 'a', 'b']);
  });

  it('drops into the middle half of a container as its last child', () => {
    const { drop, childrenAfter } = setup();
    const result = drop('b', 14);
    expect(result).toMatchObject({
      kind: 'move',
      parent: 'a',
      index: 1,
      marker: { kind: 'inside', row: 0 },
    });
    expect(childrenAfter(result, 'b', 'a')).toEqual(['a1', 'b']);
  });

  it('drops below an expanded container as its first child', () => {
    const { drop, childrenAfter } = setup();
    const result = drop('label', 24);
    expect(result).toMatchObject({
      kind: 'move',
      parent: 'a',
      index: 0,
      marker: { kind: 'line', top: ROW_HEIGHT, depth: 1 },
    });
    expect(childrenAfter(result, 'label', 'a')).toEqual(['label', 'a1']);
  });

  it('appends to the page root when released below every row', () => {
    const { drop, childrenAfter } = setup();
    const result = drop('a', 1000);
    expect(result).toMatchObject({
      kind: 'move',
      parent: 'root',
      index: 2,
      marker: { kind: 'line', top: 4 * ROW_HEIGHT, depth: 0 },
    });
    expect(childrenAfter(result, 'a', 'root')).toEqual(['b', 'label', 'a']);
  });

  it('forbids dropping a node onto its own descendant or itself', () => {
    const { drop } = setup();
    // a1 is a's child: before, middle and after it would all put a inside a.
    expect(drop('a', 28 + 2)).toEqual({ kind: 'forbidden' });
    expect(drop('a', 28 + 14)).toEqual({ kind: 'forbidden' });
    expect(drop('a', 28 + 26)).toEqual({ kind: 'forbidden' });
    expect(drop('a', 14)).toEqual({ kind: 'forbidden' });
  });

  it('treats the middle of a layout-none node as before/after, never inside', () => {
    const { drop, childrenAfter } = setup();
    const upper = drop('a', 84 + 10);
    expect(upper).toMatchObject({ kind: 'move', parent: 'root', index: 1 });
    expect(childrenAfter(upper, 'a', 'root')).toEqual(['b', 'a', 'label']);
    const lower = drop('a', 84 + 17);
    expect(lower).toMatchObject({ kind: 'move', parent: 'root', index: 2 });
  });

  it('reports no move when the node would stay where it is', () => {
    const { drop } = setup();
    // b sits right before label; "before label" is b's own place.
    expect(drop('b', 84 + 2)).toEqual({ kind: 'none' });
    // label is already the root's last child.
    expect(drop('label', 1000)).toEqual({ kind: 'none' });
  });

  it('reports no move for no rows, an unknown dragged id or a non-finite pointer', () => {
    const { rows, drop } = setup();
    const options = { getParent: () => undefined, canContain: () => true };
    expect(computeLayerDrop([], 'a', 10, options)).toEqual({ kind: 'none' });
    expect(computeLayerDrop(rows, 'missing', 10, options)).toEqual({ kind: 'none' });
    expect(drop('a', Number.NaN)).toEqual({ kind: 'none' });
  });

  it('clamps a pointer above the first row to the first row', () => {
    const { drop } = setup();
    expect(drop('b', -50)).toMatchObject({ kind: 'move', parent: 'root', index: 0 });
  });
});

describe('visibleRange', () => {
  it('keeps the visible rows plus the overscan on both sides', () => {
    expect(visibleRange(1000, 0, 280)).toEqual({ start: 0, end: 20 });
    expect(visibleRange(1000, 28 * 100, 280)).toEqual({ start: 90, end: 120 });
  });

  it('clamps to the row count at the end and for odd inputs', () => {
    expect(visibleRange(1000, 28 * 995, 280)).toEqual({ start: 985, end: 1000 });
    expect(visibleRange(5, Number.NaN, -10)).toEqual({ start: 0, end: 5 });
  });

  it('is empty for zero rows', () => {
    expect(visibleRange(0, 100, 500)).toEqual({ start: 0, end: 0 });
  });
});

describe('the root row of a component original', () => {
  /** smallDocument with the root as a row: y 0–28 root · 28–56 a · 56–84 a1 · 84–112 b · 112–140 label */
  const withRootRow = (doc: CanvasDocument = smallDocument()) => {
    const store = createEditorStore({ doc });
    const rows = flattenTree(doc, 'root', NO_COLLAPSE, { rootRow: true });
    const options = {
      getParent: store.getState().getParent,
      canContain: (id: NodeId) => doc.nodes[id]?.layout.mode !== 'none',
    };
    return {
      rows,
      drop: (dragged: NodeId, y: number) => computeLayerDrop(rows, dragged, y, options),
    };
  };

  it('is the first row at depth 0, its children one level down', () => {
    const { rows } = withRootRow();
    expect(rows.map((row) => [row.id, row.depth, row.root ?? false])).toEqual([
      ['root', 0, true],
      ['a', 1, false],
      ['a1', 2, false],
      ['b', 1, false],
      ['label', 1, false],
    ]);
    expect(flattenTree(smallDocument(), 'root', new Set(['root']), { rootRow: true })).toHaveLength(
      1,
    );
  });

  it('takes drops into itself, never beside it, and never moves', () => {
    const { drop } = withRootRow();
    // Top edge of the root row: into the root, at its end (a1 comes up out of a).
    expect(drop('a1', 2)).toEqual({
      kind: 'move',
      parent: 'root',
      index: 3,
      marker: { kind: 'inside', row: 0 },
    });
    // label is already the root's last child: dropping it there changes nothing.
    expect(drop('label', 2)).toEqual({ kind: 'none' });
    // Bottom edge: the root's first place.
    expect(drop('label', 26)).toMatchObject({ kind: 'move', parent: 'root', index: 0 });
    // Below every row: the root's end.
    expect(drop('a', 500)).toMatchObject({ kind: 'move', parent: 'root', index: 2 });
    expect(drop('root', 100)).toEqual({ kind: 'none' });
  });

  it('takes no drop at all when the root holds nothing (a leaf root)', () => {
    const doc = smallDocument();
    doc.nodes['root'] = text('root', 'Leaf');
    const { rows, drop } = withRootRow(doc);
    expect(rows.map((row) => row.id)).toEqual(['root']);
    expect(drop('root', 2)).toEqual({ kind: 'none' });
    expect(drop('root', 500)).toEqual({ kind: 'none' });
  });
});
