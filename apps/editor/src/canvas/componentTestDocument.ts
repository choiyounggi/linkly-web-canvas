// A fixture for tests of editing a component's original. Not used by the app.
import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import { frame, text } from '../store/testDocument';

export const localInstance = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'local', id: 'cmp_row' },
    layout: { mode: 'none' },
    ...extra,
  });

/**
 * page_home → root ─┬─ inst1 (UserRow)
 *                   ├─ inst2 (UserRow, title "Bob")
 *                   ├─ btn (ui-kit Button)
 *                   └─ label (text "Hello")
 * UserRow (cmp_row) → row ─┬─ name (text "Alice", exposed as title)
 *                          └─ box ── inner (text "Inner")
 */
export function componentDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { page_home: { id: 'page_home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['inst1', 'inst2', 'btn', 'label'] }),
      inst1: localInstance('inst1'),
      inst2: localInstance('inst2', { props: { title: 'Bob' } }),
      btn: frame('btn', {
        kind: 'instance',
        component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
        layout: { mode: 'none' },
        props: { label: 'Go' },
      }),
      label: text('label', 'Hello'),
      row: frame('row', { children: ['name', 'box'] }),
      name: text('name', 'Alice'),
      box: frame('box', { children: ['inner'] }),
      inner: text('inner', 'Inner'),
    },
    components: {
      cmp_row: {
        id: 'cmp_row',
        name: 'UserRow',
        root: 'row',
        props: [{ name: 'title', target: { node: 'name', field: 'text' } }],
      },
    },
    tokens: {},
  };
}

/**
 * componentDocument, plus Badge (cmp_badge) → badge ── badge_t (text "New"),
 * used inside UserRow as `nb` (row ─ name, box, nb), and Leaf (cmp_leaf),
 * whose root is the text node `leaf`, used on the page as `inst_leaf`.
 */
export function nestedDocument(): CanvasDocument {
  const doc = componentDocument();
  doc.nodes['root'] = {
    ...doc.nodes['root']!,
    children: ['inst1', 'inst2', 'btn', 'label', 'inst_leaf'],
  };
  doc.nodes['inst_leaf'] = localInstance('inst_leaf', {
    component: { source: 'local', id: 'cmp_leaf' },
  });
  doc.nodes['row'] = { ...doc.nodes['row']!, children: ['name', 'box', 'nb'] };
  doc.nodes['nb'] = localInstance('nb', { component: { source: 'local', id: 'cmp_badge' } });
  doc.nodes['badge'] = frame('badge', { children: ['badge_t'] });
  doc.nodes['badge_t'] = text('badge_t', 'New');
  doc.nodes['leaf'] = text('leaf', 'Leaf');
  doc.components['cmp_badge'] = { id: 'cmp_badge', name: 'Badge', root: 'badge', props: [] };
  doc.components['cmp_leaf'] = { id: 'cmp_leaf', name: 'Leaf', root: 'leaf', props: [] };
  return doc;
}

/**
 * componentDocument with UserRow's axes size (sm, md, lg; default md) and
 * tone (light, dark; default light). `row` has a background on size lg and
 * on tone dark; inst2 chooses size lg.
 */
export function variantDocument(): CanvasDocument {
  const doc = componentDocument();
  doc.components['cmp_row'] = {
    ...doc.components['cmp_row']!,
    variants: [
      { name: 'size', options: ['sm', 'md', 'lg'], default: 'md' },
      { name: 'tone', options: ['light', 'dark'], default: 'light' },
    ],
  };
  doc.nodes['row'] = {
    ...doc.nodes['row']!,
    style: { background: '#ffffff', color: '#111111' },
    variantStyles: {
      size: { lg: { background: '#00ff00' } },
      tone: { dark: { background: '#000000', color: '#eeeeee' } },
    },
  };
  doc.nodes['inst2'] = { ...doc.nodes['inst2']!, props: { title: 'Bob', size: 'lg' } };
  return doc;
}
