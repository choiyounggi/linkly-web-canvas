import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { createNodeFromPalette, resolveCreatableEntry } from '../canvas/createNode';
import { CYCLE_ENTRY_TITLE } from '../components/componentManage';
import { createEditorStore, EditorStoreProvider, type EditorStore } from '../store';
import { frame } from '../store/testDocument';
import { LOCAL_GROUP_TITLE, Palette, type PaletteActions } from './Palette';
import { staticPaletteSource } from './paletteSource';

const inst = (id: string, component: string): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'local', id: component },
    layout: { mode: 'none' },
  });

/**
 * Page: root ─ i1, i2 (UserRow)
 * UserRow (c_row): cr      Card (c_card): cd ─ cd_i (UserRow)
 * Outer (c_outer): co ─ co_i (Card)      Avatar (c_avatar): ca
 */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['i1', 'i2'] }),
      i1: inst('i1', 'c_row'),
      i2: inst('i2', 'c_row'),
      cr: frame('cr'),
      cd: frame('cd', { children: ['cd_i'] }),
      cd_i: inst('cd_i', 'c_row'),
      co: frame('co', { children: ['co_i'] }),
      co_i: inst('co_i', 'c_card'),
      ca: frame('ca'),
    },
    components: {
      c_row: { id: 'c_row', name: 'UserRow', root: 'cr', props: [] },
      c_card: { id: 'c_card', name: 'Card', root: 'cd', props: [] },
      c_outer: { id: 'c_outer', name: 'Outer', root: 'co', props: [] },
      c_avatar: { id: 'c_avatar', name: 'Avatar', root: 'ca', props: [] },
    },
    tokens: {},
  };
}

/** Inserts like the canvas does for a page with nothing selected: at the end of the page root. */
const insertingActions = (store: EditorStore): PaletteActions => ({
  canCreate: (id) => resolveCreatableEntry(id, null, store.getState().doc.components) !== null,
  insert: (id) => {
    const { doc, dispatch } = store.getState();
    const entry = resolveCreatableEntry(id, null, doc.components);
    if (entry === null) return;
    const root = doc.nodes.root!;
    dispatch({
      t: 'insert',
      parent: 'root',
      index: root.children.length,
      nodes: [createNodeFromPalette(entry, 'new1')],
    });
  },
});

function setup(doc = makeDoc()) {
  const store = createEditorStore({ doc });
  function Owner() {
    const [query, setQuery] = useState('');
    return (
      <Palette
        source={staticPaletteSource}
        query={query}
        onQueryChange={setQuery}
        actions={insertingActions(store)}
      />
    );
  }
  render(
    <EditorStoreProvider store={store}>
      <Owner />
    </EditorStoreProvider>,
  );
  return { store, user: userEvent.setup() };
}

const group = () => screen.queryByRole('region', { name: LOCAL_GROUP_TITLE });
const localItem = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="palette-item"][data-entry-id="local:${id}"]`);

describe('Palette: this project’s components', () => {
  it('lists the components first, by name, each with its instance count and 편집', () => {
    setup();
    const region = group()!;
    expect(screen.getAllByRole('heading')[0]?.textContent).toBe(LOCAL_GROUP_TITLE);
    const items = within(region).getAllByTestId('palette-item');
    expect(items.map((item) => item.dataset.entryId)).toEqual([
      'local:c_avatar',
      'local:c_card',
      'local:c_outer',
      'local:c_row',
    ]);
    expect(items.map((item) => item.textContent)).toEqual([
      'Avatar인스턴스 0',
      'Card인스턴스 1',
      'Outer인스턴스 0',
      'UserRow인스턴스 3',
    ]);
    expect(within(region).getByRole('button', { name: 'UserRow 편집' })).toBeTruthy();
  });

  it('hides the group when the document has no component', () => {
    setup({ ...makeDoc(), components: {} });
    expect(group()).toBeNull();
    expect(screen.queryByText(LOCAL_GROUP_TITLE)).toBeNull();
    expect(screen.getAllByTestId('palette-item').length).toBe(staticPaletteSource.list().length);
  });

  it('filters by name like the other groups, and shows the empty state when nothing matches', async () => {
    const { user } = setup();
    await user.type(screen.getByLabelText('컴포넌트 검색'), 'ROW');
    expect(
      within(group()!)
        .getAllByTestId('palette-item')
        .map((i) => i.dataset.entryId),
    ).toEqual(['local:c_row']);
    await user.clear(screen.getByLabelText('컴포넌트 검색'));
    await user.type(screen.getByLabelText('컴포넌트 검색'), 'Stack');
    expect(group()).toBeNull();
    await user.clear(screen.getByLabelText('컴포넌트 검색'));
    await user.type(screen.getByLabelText('컴포넌트 검색'), 'zzz');
    expect(screen.getByTestId('palette-empty').textContent).toContain('검색 결과가 없습니다');
  });

  it('inserts an instance without overrides on Enter, and counts it', async () => {
    const { store, user } = setup();
    localItem('c_avatar')!.focus();
    await user.keyboard('{Enter}');
    const created = store.getState().doc.nodes.new1;
    expect(created).toMatchObject({
      kind: 'instance',
      component: { source: 'local', id: 'c_avatar' },
      props: {},
    });
    expect(store.getState().doc.nodes.root!.children).toEqual(['i1', 'i2', 'new1']);
    expect(localItem('c_avatar')!.textContent).toBe('Avatar인스턴스 1');
  });

  it('opens a component’s original with 편집', async () => {
    const { store, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Card 편집' }));
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'c_card' });
  });

  it('while UserRow’s original is shown, disables UserRow and every component holding it', async () => {
    const { store, user } = setup();
    act(() => {
      store.getState().setSurface({ kind: 'component', id: 'c_row' });
    });
    for (const id of ['c_row', 'c_card', 'c_outer']) {
      expect(localItem(id)!.getAttribute('aria-disabled')).toBe('true');
      expect(localItem(id)!.title).toBe(CYCLE_ENTRY_TITLE);
    }
    expect(localItem('c_avatar')!.getAttribute('aria-disabled')).toBeNull();
    expect(localItem('c_avatar')!.title).toBe('');

    // Enter on a disabled one inserts nothing.
    const before = store.getState().doc;
    localItem('c_card')!.focus();
    await user.keyboard('{Enter}');
    expect(store.getState().doc).toBe(before);

    // Back on the page nothing is blocked.
    act(() => {
      store.getState().setSurface({ kind: 'page' });
    });
    expect(localItem('c_row')!.getAttribute('aria-disabled')).toBeNull();
  });
});
