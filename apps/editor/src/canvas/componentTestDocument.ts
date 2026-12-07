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
