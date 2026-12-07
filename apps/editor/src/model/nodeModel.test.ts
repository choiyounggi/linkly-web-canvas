import type { CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { frame, smallDocument, text } from '../store/testDocument';
import {
  effectiveStyle,
  isEffectivelyHidden,
  isEffectivelyLocked,
  nodeLabel,
  stateStyle,
  stateStyleOp,
  styleOpAt,
} from './nodeModel';

const PARENTS: Record<string, string> = { a: 'root', a1: 'a', b: 'root', label: 'root' };
const getParent = (id: string) => PARENTS[id];

describe('isEffectivelyLocked / isEffectivelyHidden', () => {
  it('inherits the flag from any ancestor, not from siblings', () => {
    const doc = smallDocument();
    doc.nodes.a = { ...doc.nodes.a!, meta: { locked: true } };
    doc.nodes.b = { ...doc.nodes.b!, meta: { hidden: true } };
    expect(isEffectivelyLocked(doc.nodes, getParent, 'a1')).toBe(true);
    expect(isEffectivelyLocked(doc.nodes, getParent, 'a')).toBe(true);
    expect(isEffectivelyLocked(doc.nodes, getParent, 'label')).toBe(false);
    expect(isEffectivelyHidden(doc.nodes, getParent, 'b')).toBe(true);
    expect(isEffectivelyHidden(doc.nodes, getParent, 'a1')).toBe(false);
  });

  it('treats an explicit false and an unknown id as not set', () => {
    const doc = smallDocument();
    doc.nodes.a = { ...doc.nodes.a!, meta: { locked: false } };
    expect(isEffectivelyLocked(doc.nodes, getParent, 'a1')).toBe(false);
    expect(isEffectivelyLocked(doc.nodes, getParent, 'ghost')).toBe(false);
  });

  it('stops on a parent cycle instead of hanging', () => {
    const doc = smallDocument();
    const cyclic = (id: string) => (id === 'a' ? 'a1' : id === 'a1' ? 'a' : undefined);
    expect(isEffectivelyLocked(doc.nodes, cyclic, 'a1')).toBe(false);
  });
});

describe('effectiveStyle and styleOpAt', () => {
  const node = frame('n', {
    style: { width: 400, height: 100 },
    responsive: { tablet: { width: 300 }, mobile: { height: 50 } },
  });

  it('cascades desktop, then tablet, then mobile', () => {
    expect(effectiveStyle(node, 'desktop')).toEqual({ width: 400, height: 100 });
    expect(effectiveStyle(node, 'tablet')).toEqual({ width: 300, height: 100 });
    expect(effectiveStyle(node, 'mobile')).toEqual({ width: 300, height: 50 });
  });

  it('returns the base style object itself on desktop and an empty one for an empty node', () => {
    expect(effectiveStyle(node, 'desktop')).toBe(node.style);
    expect(effectiveStyle(frame('e'), 'mobile')).toEqual({});
  });

  it('puts desktop edits in the base style and others in their layer', () => {
    expect(styleOpAt('n', 'desktop', { width: 10 })).toEqual({
      t: 'setStyle',
      id: 'n',
      patch: { width: 10 },
    });
    expect(styleOpAt('n', 'mobile', { width: null })).toEqual({
      t: 'setStyle',
      id: 'n',
      bp: 'mobile',
      patch: { width: null },
    });
  });
});

describe('stateStyle and stateStyleOp', () => {
  const node = frame('n', {
    style: { background: '#fff', color: 'black' },
    states: { hover: { background: '#eee' } },
  });

  it('puts the state layer over the base style', () => {
    expect(stateStyle(node, 'hover')).toEqual({ background: '#eee', color: 'black' });
  });

  it('shows the base style for a state without a layer, and {} for an empty node', () => {
    expect(stateStyle(node, 'active')).toEqual(node.style);
    expect(stateStyle(frame('e'), 'disabled')).toEqual({});
  });

  it('puts state edits in the state layer, with no breakpoint', () => {
    const op = stateStyleOp('n', 'focus', { background: null });
    expect(op).toEqual({ t: 'setStyle', id: 'n', state: 'focus', patch: { background: null } });
    expect('bp' in op).toBe(false);
  });
});

describe('nodeLabel', () => {
  it('prefers the trimmed own name, then what the node is', () => {
    const instance: CanvasNode = {
      ...frame('i', { layout: { mode: 'none' } }),
      kind: 'instance',
      component: { source: 'pack', pack: 'ui-kit', name: 'Button' },
    };
    expect(nodeLabel({ ...instance, meta: { name: '  저장 버튼 ' } })).toBe('저장 버튼');
    expect(nodeLabel(instance)).toBe('Button');
    expect(nodeLabel(text('t', '  hello \n world '))).toBe('hello world');
    expect(nodeLabel(frame('f'))).toBe('Stack');
    expect(nodeLabel(frame('g', { layout: { mode: 'free' } }))).toBe('Frame');
    expect(nodeLabel(frame('e', { kind: 'element', tag: 'section' }))).toBe('<section>');
  });

  it('falls back for a blank name, empty text and an instance without a component', () => {
    expect(nodeLabel(frame('f', { meta: { name: '   ' } }))).toBe('Stack');
    expect(nodeLabel(text('t', ''))).toBe('Text');
    expect(nodeLabel(frame('i', { kind: 'instance' }))).toBe('Instance');
  });

  it('calls a local instance by its component name, or its id when the component is unknown', () => {
    const instance: CanvasNode = {
      ...frame('i', { layout: { mode: 'none' } }),
      kind: 'instance',
      component: { source: 'local', id: 'c_row' },
    };
    const components = { c_row: { id: 'c_row', name: 'UserRow', root: 'r', props: [] } };
    expect(nodeLabel(instance, components)).toBe('UserRow');
    expect(nodeLabel({ ...instance, meta: { name: 'Row A' } }, components)).toBe('Row A');
    expect(nodeLabel(instance, {})).toBe('c_row');
    expect(nodeLabel(instance)).toBe('c_row');
  });

  it('cuts long text at 24 characters, counting a Korean syllable as one', () => {
    expect(nodeLabel(text('t', '가'.repeat(24)))).toBe('가'.repeat(24));
    expect(nodeLabel(text('t', '가'.repeat(25)))).toBe(`${'가'.repeat(24)}…`);
  });
});
