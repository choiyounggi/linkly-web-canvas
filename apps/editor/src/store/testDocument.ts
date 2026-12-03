// Fixtures for the store tests. Not exported from index.ts.
import type { CanvasDocument, CanvasNode } from '@linkly/ir';

/** A frame with a column stack; `extra` overrides any field. */
export const frame = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: {
    mode: 'stack',
    direction: 'column',
    gap: 0,
    align: 'stretch',
    justify: 'start',
    wrap: false,
  },
  style: {},
  children: [],
  ...extra,
});

export const text = (id: string, value: string): CanvasNode =>
  frame(id, { kind: 'text', text: value, layout: { mode: 'none' } });

/**
 * page_home → root ─┬─ a ── a1 (text "A1")
 *                   ├─ b
 *                   └─ label (text "Hello")
 */
export function smallDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { page_home: { id: 'page_home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['a', 'b', 'label'] }),
      a: frame('a', { children: ['a1'] }),
      a1: text('a1', 'A1'),
      b: frame('b'),
      label: text('label', 'Hello'),
    },
    components: {},
    tokens: {},
  };
}

/** One page: root → `groups` frames, each holding `perGroup` text leaves. */
export function wideDocument(groups: number, perGroup: number): CanvasDocument {
  const nodes: Record<string, CanvasNode> = {};
  const groupIds: string[] = [];
  for (let g = 0; g < groups; g++) {
    const leafIds: string[] = [];
    for (let l = 0; l < perGroup; l++) {
      const id = `g${g}_l${l}`;
      nodes[id] = text(id, id);
      leafIds.push(id);
    }
    nodes[`g${g}`] = frame(`g${g}`, { children: leafIds });
    groupIds.push(`g${g}`);
  }
  nodes.root = frame('root', { children: groupIds });
  return {
    schemaVersion: 1,
    pages: { page_home: { id: 'page_home', name: 'Home', route: '/', root: 'root' } },
    nodes,
    components: {},
    tokens: {},
  };
}
