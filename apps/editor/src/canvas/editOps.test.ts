import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { applyOps, type CanvasDocument, type CanvasNode, type NodeId } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { buildParentIndex } from '../store/parentIndex';
import { frame, smallDocument, text } from '../store/testDocument';
import {
  deleteOps,
  duplicateOps,
  editableSelection,
  escapeSelection,
  moveOps,
  nudgeOps,
  textEditOp,
  textEditTarget,
} from './editOps';

const parents = (doc: CanvasDocument) => {
  const index = buildParentIndex(doc);
  return (id: NodeId) => index.get(id);
};

/** root (column stack) → s (column stack: t1 t2 t3), f (free: p q), label */
function sample(): CanvasDocument {
  const doc = smallDocument();
  doc.nodes = {
    root: frame('root', { children: ['s', 'f', 'label'] }),
    s: frame('s', { children: ['t1', 't2', 't3'] }),
    t1: text('t1', 'one'),
    t2: text('t2', 'two'),
    t3: text('t3', 'three'),
    f: frame('f', { layout: { mode: 'free' }, children: ['p', 'q'] }),
    p: frame('p', { style: { x: 5, y: 7 } }),
    q: frame('q'),
    label: text('label', 'Hello'),
  };
  return doc;
}

const lock = (doc: CanvasDocument, id: NodeId): CanvasDocument => ({
  ...doc,
  nodes: { ...doc.nodes, [id]: { ...doc.nodes[id]!, meta: { locked: true } } },
});

const childrenAfter = (doc: CanvasDocument, ops: Parameters<typeof applyOps>[1], id: NodeId) =>
  applyOps(doc, ops).doc.nodes[id]?.children;

describe('editableSelection and deleteOps', () => {
  it('removes each selected node once, skipping descendants of other selected nodes', () => {
    const doc = sample();
    expect(deleteOps(doc, ['t2', 's', 't1', 'label'], parents(doc))).toEqual([
      { t: 'remove', id: 's' },
      { t: 'remove', id: 'label' },
    ]);
  });

  it('makes no op for the page root, locked nodes, children of locked nodes or unknown ids', () => {
    const doc = lock(sample(), 's');
    expect(deleteOps(doc, ['root', 's', 't1', 'missing'], parents(doc))).toEqual([]);
    expect(editableSelection(doc, [], parents(doc))).toEqual([]);
  });
});

describe('duplicateOps', () => {
  it('copies each node right after its original and returns the copies', () => {
    const doc = sample();
    let n = 0;
    const { ops, copies } = duplicateOps(
      doc,
      ['t1', 't2'],
      parents(doc),
      'desktop',
      () => `c${++n}`,
    );
    expect(copies).toEqual(['c1', 'c2']);
    expect(childrenAfter(doc, ops, 's')).toEqual(['t1', 'c1', 't2', 'c2', 't3']);
  });

  it('moves a copy in a free parent by 10px, in the layer of the current breakpoint', () => {
    const doc = sample();
    const desktop = duplicateOps(doc, ['p'], parents(doc), 'desktop', () => 'c');
    expect(applyOps(doc, desktop.ops).doc.nodes['c']?.style).toEqual({ x: 15, y: 17 });
    const tablet = duplicateOps(doc, ['q'], parents(doc), 'tablet', () => 'd');
    const copy = applyOps(doc, tablet.ops).doc.nodes['d'] as CanvasNode;
    expect(copy.style).toEqual({});
    expect(copy.responsive?.tablet).toEqual({ x: 10, y: 10 });
  });

  it('copies nothing when only locked nodes or the root are selected', () => {
    const doc = lock(sample(), 'label');
    expect(duplicateOps(doc, ['label', 'root'], parents(doc), 'desktop', () => 'x')).toEqual({
      ops: [],
      copies: [],
    });
  });
});

describe('nudgeOps', () => {
  it('moves a node in a free parent by 1px, or 10px, with styleOpAt', () => {
    const doc = sample();
    expect(nudgeOps(doc, ['p'], parents(doc), 'desktop', 'ArrowRight', 1)).toEqual([
      { t: 'setStyle', id: 'p', patch: { x: 6 } },
    ]);
    expect(nudgeOps(doc, ['q'], parents(doc), 'mobile', 'ArrowUp', 10)).toEqual([
      { t: 'setStyle', id: 'q', bp: 'mobile', patch: { y: -10 } },
    ]);
  });

  it('uses the parent layout of the breakpoint: free only on mobile moves x/y in the mobile layer', () => {
    const doc = sample();
    doc.nodes['s'] = { ...doc.nodes['s']!, responsiveLayout: { mobile: { mode: 'free' } } };
    expect(nudgeOps(doc, ['t2'], parents(doc), 'mobile', 'ArrowRight', 1)).toEqual([
      { t: 'setStyle', id: 't2', bp: 'mobile', patch: { x: 1 } },
    ]);
    // On desktop the same parent is a column stack: ArrowRight is its cross axis.
    expect(nudgeOps(doc, ['t2'], parents(doc), 'desktop', 'ArrowRight', 1)).toEqual([]);
    // And a parent free on desktop but a stack on mobile reorders there.
    doc.nodes['f'] = {
      ...doc.nodes['f']!,
      responsiveLayout: {
        mobile: {
          mode: 'stack',
          direction: 'row',
          gap: 0,
          align: 'start',
          justify: 'start',
          wrap: false,
        },
      },
    };
    expect(
      childrenAfter(doc, nudgeOps(doc, ['p'], parents(doc), 'mobile', 'ArrowRight', 1), 'f'),
    ).toEqual(['q', 'p']);
  });

  it('duplicates with the 10px offset in the breakpoint layer where the parent is free there', () => {
    const doc = sample();
    doc.nodes['s'] = { ...doc.nodes['s']!, responsiveLayout: { mobile: { mode: 'free' } } };
    let n = 0;
    const { ops } = duplicateOps(doc, ['t1'], parents(doc), 'mobile', () => `copy${++n}`);
    const inserted = ops[0]?.t === 'insert' ? ops[0].nodes[0] : undefined;
    expect(inserted?.responsive).toEqual({ mobile: { x: 10, y: 10 } });
    expect(inserted?.style).toEqual(doc.nodes['t1']?.style);
  });

  it('reorders in a stack along its main axis and ignores the cross axis', () => {
    const doc = sample();
    const down = nudgeOps(doc, ['t1', 't2'], parents(doc), 'desktop', 'ArrowDown', 1);
    expect(childrenAfter(doc, down, 's')).toEqual(['t3', 't1', 't2']);
    const up = nudgeOps(doc, ['t3'], parents(doc), 'desktop', 'ArrowUp', 1);
    expect(childrenAfter(doc, up, 's')).toEqual(['t1', 't3', 't2']);
    expect(nudgeOps(doc, ['t2'], parents(doc), 'desktop', 'ArrowLeft', 1)).toEqual([]);
  });

  it('does nothing at the end of a stack, for locked nodes or in a grid', () => {
    const doc = sample();
    expect(nudgeOps(doc, ['t1'], parents(doc), 'desktop', 'ArrowUp', 1)).toEqual([]);
    expect(nudgeOps(doc, ['t2', 't3'], parents(doc), 'desktop', 'ArrowDown', 1)).toEqual([]);
    const locked = lock(sample(), 'p');
    expect(nudgeOps(locked, ['p'], parents(locked), 'desktop', 'ArrowRight', 1)).toEqual([]);
    const grid = sample();
    grid.nodes['s'] = {
      ...grid.nodes['s']!,
      layout: { mode: 'grid', columns: '1fr', rowGap: 0, columnGap: 0 },
    };
    expect(nudgeOps(grid, ['t2'], parents(grid), 'desktop', 'ArrowDown', 1)).toEqual([]);
  });
});

describe('moveOps', () => {
  it('uses the index after the move when going later in the same parent', () => {
    const doc = sample();
    // Insertion index 2 means "between t2 and t3": t1 lands at index 1.
    const ops = moveOps(doc, ['t1'], 's', 2, parents(doc));
    expect(ops).toEqual([{ t: 'move', id: 't1', parent: 's', index: 1 }]);
    expect(childrenAfter(doc, ops, 's')).toEqual(['t2', 't1', 't3']);
  });

  it('moves several siblings together, into another container too', () => {
    const doc = sample();
    expect(childrenAfter(doc, moveOps(doc, ['t1', 't2'], 's', 3, parents(doc)), 's')).toEqual([
      't3',
      't1',
      't2',
    ]);
    const across = moveOps(doc, ['t2'], 'root', 1, parents(doc));
    expect(childrenAfter(doc, across, 'root')).toEqual(['s', 't2', 'f', 'label']);
  });

  it('makes no op into the node itself or its descendant, for locked nodes or for no change', () => {
    const doc = sample();
    expect(moveOps(doc, ['s'], 's', 0, parents(doc))).toEqual([]);
    expect(moveOps(doc, ['root'], 't1', 0, parents(doc))).toEqual([]);
    expect(moveOps(doc, ['t1'], 's', 1, parents(doc))).toEqual([]);
    const locked = lock(sample(), 't1');
    expect(moveOps(locked, ['t1'], 'root', 0, parents(locked))).toEqual([]);
    expect(moveOps(doc, ['t1'], 'missing', 0, parents(doc))).toEqual([]);
  });
});

const BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', default: '버튼' } },
};
const TEXT: PaletteEntry = {
  ...BUTTON,
  name: 'Text',
  props: { text: { type: 'text', multiline: true }, label: { type: 'text' } },
};
const instance = (id: string, name: string, props: CanvasNode['props'] = {}): CanvasNode => ({
  ...frame(id, { kind: 'instance', layout: { mode: 'none' }, props }),
  component: { source: 'pack', pack: '@linkly/ui-kit', name },
});

describe('textEditTarget and textEditOp', () => {
  it('edits a text node with setText and a component with its text or label prop', () => {
    const doc = sample();
    doc.nodes['btn'] = instance('btn', 'Button');
    doc.nodes['txt'] = instance('txt', 'Text', { text: 'body' });
    const palette = [BUTTON, TEXT];
    expect(textEditTarget(doc.nodes['label']!, palette)).toEqual({ type: 'text' });
    expect(textEditTarget(doc.nodes['txt']!, palette)).toEqual({ type: 'prop', prop: 'text' });
    expect(textEditOp(doc, palette, 'label', 'Bye')).toEqual({
      t: 'setText',
      id: 'label',
      text: 'Bye',
    });
    expect(textEditOp(doc, palette, 'btn', 'Go')).toEqual({
      t: 'setProps',
      id: 'btn',
      patch: { label: 'Go' },
    });
  });

  it('makes no op when the text is unchanged, including a prop still at its default', () => {
    const doc = sample();
    doc.nodes['btn'] = instance('btn', 'Button');
    expect(textEditOp(doc, [BUTTON], 'label', 'Hello')).toBeNull();
    expect(textEditOp(doc, [BUTTON], 'btn', '버튼')).toBeNull();
  });

  it('refuses frames, unknown components, bound props and missing nodes', () => {
    const doc = sample();
    doc.nodes['bound'] = instance('bound', 'Button', { label: { bind: 'item.title' } });
    doc.nodes['other'] = instance('other', 'Chart');
    expect(textEditTarget(doc.nodes['s']!, [BUTTON])).toBeNull();
    expect(textEditTarget(doc.nodes['other']!, [BUTTON])).toBeNull();
    expect(textEditTarget(doc.nodes['bound']!, [BUTTON])).toBeNull();
    expect(textEditTarget(instance('x', 'Button'), null)).toBeNull();
    expect(textEditOp(doc, [BUTTON], 'missing', 'x')).toBeNull();
  });
});

describe('escapeSelection', () => {
  it('selects the parent of the primary selection', () => {
    const doc = sample();
    expect(escapeSelection(['label', 't2'], parents(doc))).toEqual(['s']);
  });

  it('clears when the parent is the page root or nothing is selected', () => {
    const doc = sample();
    expect(escapeSelection(['s'], parents(doc))).toEqual([]);
    expect(escapeSelection(['root'], parents(doc))).toEqual([]);
    expect(escapeSelection([], parents(doc))).toEqual([]);
  });
});
