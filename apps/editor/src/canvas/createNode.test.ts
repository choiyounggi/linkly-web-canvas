import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { applyOp, createSequentialIdGenerator } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { smallDocument } from '../store/testDocument';
import {
  cloneSubtree,
  createNodeFromPalette,
  localEntryId,
  packEntryId,
  resolveCreatableEntry,
} from './createNode';

const BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: {
    label: { type: 'text', default: '버튼' },
    disabled: { type: 'boolean', default: false },
    onClick: { type: 'event', signature: '() => void' },
    size: { type: 'enum', options: ['sm', 'md'] },
  },
};
const CARD: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Card',
  category: '레이아웃',
  defaultSize: { width: 320, height: 'hug' },
  canHaveChildren: true,
  props: {},
};

describe('createNodeFromPalette', () => {
  it('makes the three layout presets', () => {
    expect(createNodeFromPalette({ type: 'layout', name: 'Frame' }, 'n_1')).toEqual({
      id: 'n_1',
      kind: 'frame',
      props: {},
      children: [],
      layout: { mode: 'free' },
      style: { width: 320, height: 200 },
    });
    expect(createNodeFromPalette({ type: 'layout', name: 'Stack' }, 'n_2')).toMatchObject({
      kind: 'frame',
      layout: { mode: 'stack', direction: 'column', gap: 8 },
      style: { width: 320, height: 'hug', paddingTop: 16, paddingLeft: 16 },
    });
    expect(createNodeFromPalette({ type: 'layout', name: 'Grid' }, 'n_3')).toMatchObject({
      layout: { mode: 'grid', columns: 'repeat(2, 1fr)', rowGap: 8, columnGap: 8 },
      style: { width: 320 },
    });
  });

  it('makes a pack instance with only the props that have a default', () => {
    expect(createNodeFromPalette({ type: 'pack', entry: BUTTON }, 'n_b')).toEqual({
      id: 'n_b',
      kind: 'instance',
      component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
      props: { label: '버튼', disabled: false },
      layout: { mode: 'none' },
      style: { width: 'hug', height: 'hug' },
      children: [],
    });
    expect(createNodeFromPalette({ type: 'pack', entry: CARD }, 'n_c').layout).toMatchObject({
      mode: 'stack',
      direction: 'column',
      gap: 8,
    });
  });

  it('gives a component without props empty props, and the node passes an insert op', () => {
    const node = createNodeFromPalette({ type: 'pack', entry: CARD }, 'n_new');
    expect(node.props).toEqual({});
    const result = applyOp(smallDocument(), {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [node],
    });
    expect(result.doc.nodes['root']?.children[0]).toBe('n_new');
  });
});

describe('resolveCreatableEntry', () => {
  it('knows the presets with or without a runtime palette', () => {
    expect(resolveCreatableEntry('stack', null)).toEqual({ type: 'layout', name: 'Stack' });
    expect(resolveCreatableEntry('grid', [])).toEqual({ type: 'layout', name: 'Grid' });
  });

  it('finds pack components only in the runtime palette', () => {
    expect(resolveCreatableEntry(packEntryId(BUTTON), [BUTTON])).toEqual({
      type: 'pack',
      entry: BUTTON,
    });
    expect(resolveCreatableEntry('button', null)).toBeNull();
    expect(resolveCreatableEntry(packEntryId(BUTTON), null)).toBeNull();
    expect(resolveCreatableEntry('', [BUTTON])).toBeNull();
  });

  it('finds a local component only in the document', () => {
    const components = { card: { id: 'card', name: 'Card', root: 'a', props: [] } };
    expect(resolveCreatableEntry(localEntryId('card'), null, components)).toEqual({
      type: 'local',
      componentId: 'card',
    });
    expect(resolveCreatableEntry(localEntryId('ghost'), [BUTTON], components)).toBeNull();
    expect(resolveCreatableEntry(localEntryId('card'), null)).toBeNull();
    expect(resolveCreatableEntry('local:', null, components)).toBeNull();
  });
});

describe('createNodeFromPalette for a local component', () => {
  it('makes an instance without overrides that an insert op takes', () => {
    const doc = smallDocument();
    doc.components['card'] = { id: 'card', name: 'Card', root: 'b', props: [] };
    doc.nodes['root'] = { ...doc.nodes['root']!, children: ['a', 'label'] };
    const node = createNodeFromPalette({ type: 'local', componentId: 'card' }, 'inst');
    expect(node).toEqual({
      id: 'inst',
      kind: 'instance',
      component: { source: 'local', id: 'card' },
      props: {},
      children: [],
      layout: { mode: 'none' },
      style: {},
    });
    const { doc: after } = applyOp(doc, { t: 'insert', parent: 'root', index: 0, nodes: [node] });
    expect(after.nodes['root']!.children[0]).toBe('inst');
  });
});

describe('cloneSubtree', () => {
  it('copies a subtree with new ids, root first, without changing the original', () => {
    const doc = smallDocument();
    const nodes = cloneSubtree(doc, 'a', createSequentialIdGenerator().bind(null, 'c'));
    expect(nodes.map((n) => n.id)).toEqual(['c_1', 'c_2']);
    expect(nodes[0]?.children).toEqual(['c_2']);
    expect(nodes[1]?.text).toBe('A1');
    nodes[1]!.text = 'changed';
    expect(doc.nodes['a1']?.text).toBe('A1');
  });

  it('returns nothing for an unknown id and drops import positions', () => {
    const doc = smallDocument();
    doc.nodes['b'] = { ...doc.nodes['b']!, source: { file: 'a.tsx', start: 0, end: 5 } };
    expect(cloneSubtree(doc, 'missing', () => 'x')).toEqual([]);
    expect(cloneSubtree(doc, 'b', () => 'copy')[0]).not.toHaveProperty('source');
  });
});
