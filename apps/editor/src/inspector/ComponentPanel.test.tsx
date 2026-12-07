import { OpError, type CanvasDocument, type CanvasNode } from '@linkly/ir';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { installKeymap } from '../shell/keymap';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, text } from '../store/testDocument';
import { InspectorPanel } from './InspectorPanel';

const inst = (id: string, props: Record<string, unknown> = {}, name?: string): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'local', id: 'c_row' },
    layout: { mode: 'none' },
    props,
    ...(name !== undefined && { meta: { name } }),
  });

/**
 * Page Home: root ─ i1 (title "Bob", named "First"), i2
 * UserRow (c_row): cr (background #fff) ─ cr_t (text "Hi"), cr_s (text "Sub")
 *   exposes title → cr_t text, sub → cr_s text
 * Empty (c_empty): ce (no instance)
 */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['i1', 'i2'] }),
      i1: inst('i1', { title: 'Bob' }, 'First'),
      i2: inst('i2'),
      cr: frame('cr', { style: { background: '#ffffff' }, children: ['cr_t', 'cr_s'] }),
      cr_t: text('cr_t', 'Hi'),
      cr_s: text('cr_s', 'Sub'),
      ce: frame('ce'),
    },
    components: {
      c_row: {
        id: 'c_row',
        name: 'UserRow',
        root: 'cr',
        props: [
          { name: 'title', target: { node: 'cr_t', field: 'text' } },
          { name: 'sub', target: { node: 'cr_s', field: 'text' } },
        ],
      },
      c_empty: { id: 'c_empty', name: 'Empty', root: 'ce', props: [] },
    },
    tokens: {},
  };
}

function setup({ doc = makeDoc(), component = 'c_row', allowed = true } = {}) {
  const store = createEditorStore({ doc });
  expect(store.getState().setSurface({ kind: 'component', id: component })).toBe(true);
  const ui = (editingAllowed: boolean) => (
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={editingAllowed}>
        <InspectorPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>
  );
  const view = render(ui(allowed));
  /** The shell turning editing off and on (a project reload). */
  const setAllowed = (next: boolean) => view.rerender(ui(next));
  return { store, user: userEvent.setup(), setAllowed };
}

afterEach(() => {
  act(() => {
    selectionStore.getState().clear();
    canvasStore.setState(initialCanvasState());
  });
});

const panel = () => screen.getByTestId('component-panel');
const nameInput = () => within(panel()).getByLabelText<HTMLInputElement>('이름');
const propInput = (label: string) => within(panel()).getByLabelText<HTMLInputElement>(label);
const dialog = () => screen.queryByRole('dialog', { name: 'title 노출 해제' });
/** Focus on the page itself, where the editor's keys act on the canvas. */
const focusPage = () =>
  act(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });

describe('component panel', () => {
  it('shows above the selection’s panel with the name and the instance count', () => {
    setup();
    expect(nameInput().value).toBe('UserRow');
    expect(screen.getByTestId('component-panel-count').textContent).toBe('인스턴스 2곳');
    // Nothing is selected: the selection's empty state still follows.
    expect(screen.getByTestId('inspector-empty')).toBeTruthy();
    const rows = within(panel()).getAllByTestId('component-prop');
    expect(rows.map((row) => row.dataset.prop)).toEqual(['title', 'sub']);
    expect(rows[0]!.textContent).toContain('Hi · 글자');
  });

  it('is not shown on the page', () => {
    const store = createEditorStore({ doc: makeDoc() });
    render(
      <EditorStoreProvider store={store}>
        <InspectorPanel />
      </EditorStoreProvider>,
    );
    expect(screen.queryByTestId('component-panel')).toBeNull();
  });
});

describe('renaming the component', () => {
  it('renames on Enter in one op', async () => {
    const { store, user } = setup();
    await user.clear(nameInput());
    await user.type(nameInput(), 'ProfileRow{Enter}');
    expect(store.getState().doc.components.c_row!.name).toBe('ProfileRow');
    expect(store.getState().undoStack).toHaveLength(1);
  });

  it('refuses another component’s name and keeps the field’s message', async () => {
    const { store, user } = setup();
    await user.clear(nameInput());
    await user.type(nameInput(), 'empty{Enter}');
    expect(within(panel()).getByText('영문 대문자로 시작하고 영문·숫자만 쓰세요')).toBeTruthy();
    await user.clear(nameInput());
    await user.type(nameInput(), 'EMPTY{Enter}');
    expect(within(panel()).getByText('같은 이름의 컴포넌트가 있습니다')).toBeTruthy();
    expect(store.getState().doc.components.c_row!.name).toBe('UserRow');
    expect(store.getState().undoStack).toHaveLength(0);
  });

  it('accepts its own name in another case', async () => {
    const { store, user } = setup();
    await user.clear(nameInput());
    await user.type(nameInput(), 'Userrow');
    await user.tab();
    expect(store.getState().doc.components.c_row!.name).toBe('Userrow');
  });
});

describe('a name change the document refuses', () => {
  /** The store refuses every op until `restore` puts its dispatch back. */
  function refuseOps(store: ReturnType<typeof setup>['store']) {
    const real = store.getState().dispatch;
    store.setState({
      dispatch: () => ({ ok: false, error: new OpError('INVALID_OP', 'refused') }),
    });
    return () => store.setState({ dispatch: real });
  }

  it('keeps the typed name with the reason, and the next change that goes through clears it', async () => {
    const { store, user } = setup();
    const restore = refuseOps(store);
    await user.clear(nameInput());
    await user.type(nameInput(), 'ProfileRow{Enter}');
    expect(nameInput().value).toBe('ProfileRow');
    expect(within(panel()).getByRole('alert').textContent).toBe(
      '이름을 바꾸지 못했습니다 INVALID_OP: refused',
    );
    expect(store.getState().doc.components.c_row!.name).toBe('UserRow');

    restore();
    await user.type(nameInput(), '{Enter}');
    expect(store.getState().doc.components.c_row!.name).toBe('ProfileRow');
    expect(nameInput().value).toBe('ProfileRow');
    expect(within(panel()).queryByRole('alert')).toBeNull();
  });

  it('keeps a refused prop name, and focus on another field clears the sentence', async () => {
    const { store, user } = setup();
    const restore = refuseOps(store);
    try {
      await user.clear(propInput('Hi · 글자'));
      await user.type(propInput('Hi · 글자'), 'heading');
      // Leaving the field sends it; the sentence stays while focus moves on from it.
      await user.click(nameInput());
      expect(propInput('Hi · 글자').value).toBe('heading');
      expect(within(panel()).getByRole('alert').textContent).toContain('이름을 바꾸지 못했습니다');
      // Focus arriving on yet another field clears it; the typed name stays.
      await user.click(propInput('Sub · 글자'));
      expect(within(panel()).queryByRole('alert')).toBeNull();
      expect(propInput('Hi · 글자').value).toBe('heading');
    } finally {
      restore();
    }
  });

  it('clears a refused button’s sentence on the next focus', async () => {
    const { store, user } = setup();
    const restore = refuseOps(store);
    try {
      await user.click(within(panel()).getByRole('button', { name: 'sub 노출 해제' }));
      expect(within(panel()).getByRole('alert').textContent).toContain(
        '노출을 해제하지 못했습니다',
      );
      await user.click(nameInput());
      expect(within(panel()).queryByRole('alert')).toBeNull();
      expect(nameInput().value).toBe('UserRow');
    } finally {
      restore();
    }
  });
});

describe('exposed values', () => {
  it('renaming a prop moves the overrides to the new name; one ⌘Z puts both back', async () => {
    const { store, user } = setup();
    await user.clear(propInput('Hi · 글자'));
    await user.type(propInput('Hi · 글자'), 'heading{Enter}');
    let { doc } = store.getState();
    expect(doc.components.c_row!.props.map((prop) => prop.name)).toEqual(['heading', 'sub']);
    expect(doc.nodes.i1!.props).toEqual({ heading: 'Bob' });
    expect(store.getState().undoStack).toHaveLength(1);

    act(() => {
      store.getState().undo();
    });
    doc = store.getState().doc;
    expect(doc.components.c_row!.props.map((prop) => prop.name)).toEqual(['title', 'sub']);
    expect(doc.nodes.i1!.props).toEqual({ title: 'Bob' });
  });

  it('refuses a prop name another prop has, or a reserved one', async () => {
    const { store, user } = setup();
    await user.clear(propInput('Hi · 글자'));
    await user.type(propInput('Hi · 글자'), 'sub{Enter}');
    expect(within(panel()).getByText('같은 이름이 이미 있습니다')).toBeTruthy();
    await user.clear(propInput('Hi · 글자'));
    await user.type(propInput('Hi · 글자'), 'key{Enter}');
    expect(within(panel()).getByText('예약된 이름이라 쓸 수 없습니다')).toBeTruthy();
    expect(store.getState().undoStack).toHaveLength(0);
  });

  it('unexposes at once when no instance overrides the value', async () => {
    const { store, user } = setup();
    await user.click(within(panel()).getByRole('button', { name: 'sub 노출 해제' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.getState().doc.components.c_row!.props.map((prop) => prop.name)).toEqual([
      'title',
    ]);
  });

  it('asks first when instances override it: the list, then 취소 changes nothing', async () => {
    const { store, user } = setup();
    const before = store.getState().doc;
    const button = within(panel()).getByRole('button', { name: 'title 노출 해제' });
    await user.click(button);
    expect(dialog()).toBeTruthy();
    expect(dialog()!.textContent).toContain(
      '이 값을 덮어쓴 인스턴스 1곳의 값이 원본 값으로 돌아갑니다',
    );
    const rows = within(dialog()!).getAllByTestId('unexpose-override');
    expect(rows.map((row) => row.textContent)).toEqual(['HomeFirstBob']);
    expect(store.getState().doc).toBe(before);

    await user.click(within(dialog()!).getByRole('button', { name: '취소' }));
    expect(dialog()).toBeNull();
    expect(store.getState().doc).toBe(before);
    expect(document.activeElement).toBe(button);
  });

  it('해제 drops the prop and the override in one step; ⌘Z brings the override back', async () => {
    const { store, user } = setup();
    await user.click(within(panel()).getByRole('button', { name: 'title 노출 해제' }));
    await user.click(within(dialog()!).getByRole('button', { name: '해제' }));
    expect(dialog()).toBeNull();
    expect(store.getState().doc.components.c_row!.props.map((prop) => prop.name)).toEqual(['sub']);
    expect(store.getState().doc.nodes.i1!.props).toEqual({});
    expect(store.getState().undoStack).toHaveLength(1);

    act(() => {
      store.getState().undo();
    });
    expect(store.getState().doc.nodes.i1!.props).toEqual({ title: 'Bob' });
  });

  it('keeps keys in the dialog and closes it with Escape', async () => {
    const { store, user } = setup();
    const keys = vi.fn();
    window.addEventListener('keydown', keys);
    try {
      await user.click(within(panel()).getByRole('button', { name: 'title 노출 해제' }));
      await user.keyboard('z');
      expect(keys).not.toHaveBeenCalled();
      await user.keyboard('{Escape}');
      expect(dialog()).toBeNull();
      expect(store.getState().doc.nodes.i1!.props).toEqual({ title: 'Bob' });
    } finally {
      window.removeEventListener('keydown', keys);
    }
  });

  it('keeps Delete and ⌘Z from the canvas while open, even with focus on the page', async () => {
    const { store, user } = setup();
    // Something for ⌘Z to undo, and Delete would remove i2.
    act(() => {
      store.getState().dispatch({ t: 'setProps', id: 'i2', patch: { sub: 'Zed' } });
    });
    const uninstall = installKeymap(window, () => ({
      delete: () => store.getState().dispatch({ t: 'remove', id: 'i2' }),
      undo: () => store.getState().undo(),
    }));
    try {
      await user.click(within(panel()).getByRole('button', { name: 'title 노출 해제' }));
      expect(dialog()).toBeTruthy();
      const before = store.getState().doc;
      // Focus on the page (a click outside, a removed button): not through the dialog's keys.
      focusPage();
      fireEvent.keyDown(document.body, { key: 'Delete' });
      fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true });
      expect(store.getState().doc).toBe(before);

      // Closed: the same keys reach the canvas again.
      await user.click(within(dialog()!).getByRole('button', { name: '취소' }));
      expect(dialog()).toBeNull();
      focusPage();
      fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true });
      expect(store.getState().doc.nodes.i2!.props).toEqual({});
      fireEvent.keyDown(document.body, { key: 'Delete' });
      expect(store.getState().doc.nodes.i2).toBeUndefined();
    } finally {
      uninstall();
    }
  });

  it('closes when editing turns off (the project reloads), so 해제 cannot be sent', async () => {
    const { store, user, setAllowed } = setup();
    await user.click(within(panel()).getByRole('button', { name: 'title 노출 해제' }));
    expect(dialog()).toBeTruthy();
    act(() => setAllowed(false));
    expect(dialog()).toBeNull();
    // Editing back on does not bring the old confirmation back.
    act(() => setAllowed(true));
    expect(dialog()).toBeNull();
    expect(store.getState().doc.nodes.i1!.props).toEqual({ title: 'Bob' });
  });

  it('lists 20 overrides and says how many more', async () => {
    const doc = makeDoc();
    const ids = Array.from({ length: 21 }, (_, i) => `o${i}`);
    for (const id of ids) doc.nodes[id] = inst(id, { sub: `v${id}` });
    doc.nodes.root = frame('root', { children: ids });
    const { user } = setup({ doc });
    await user.click(within(panel()).getByRole('button', { name: 'sub 노출 해제' }));
    const box = screen.getByRole('dialog', { name: 'sub 노출 해제' });
    expect(box.textContent).toContain('인스턴스 21곳');
    expect(within(box).getAllByTestId('unexpose-override')).toHaveLength(20);
    expect(within(box).getByTestId('unexpose-more').textContent).toBe('외 1곳');
  });

  it('closes the dialog when the panel goes away', async () => {
    const { store, user } = setup();
    await user.click(within(panel()).getByRole('button', { name: 'title 노출 해제' }));
    act(() => {
      store.getState().setSurface({ kind: 'page' });
    });
    expect(dialog()).toBeNull();
  });
});

describe('값 노출하기', () => {
  it('offers the values not exposed yet and adds the checked ones', async () => {
    const { store, user } = setup();
    const rows = within(panel()).getAllByTestId('extract-candidate');
    expect(rows.map((row) => row.textContent)).toEqual(['Stack · 배경색#ffffff']);
    const add = within(panel()).getByRole<HTMLButtonElement>('button', { name: '추가' });
    expect(add.disabled).toBe(true);
    await user.click(within(rows[0]!).getByRole('checkbox'));
    await user.click(add);
    expect(store.getState().doc.components.c_row!.props).toEqual([
      { name: 'title', target: { node: 'cr_t', field: 'text' } },
      { name: 'sub', target: { node: 'cr_s', field: 'text' } },
      { name: 'stackBackground', target: { node: 'cr', field: 'style.background' } },
    ]);
    expect(within(panel()).getByTestId('component-no-candidates').textContent).toBe(
      '더 노출할 값이 없습니다',
    );
  });

  it('refuses a name an exposed prop already has', async () => {
    const { store, user } = setup();
    const row = within(panel()).getByTestId('extract-candidate');
    await user.click(within(row).getByRole('checkbox'));
    const field = within(row).getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'title');
    expect(row.textContent).toContain('같은 이름이 이미 있습니다');
    expect(within(panel()).getByRole<HTMLButtonElement>('button', { name: '추가' }).disabled).toBe(
      true,
    );
    expect(store.getState().doc.components.c_row!.props).toHaveLength(2);
  });

  it('says there is nothing more to expose for a tree with no values', () => {
    setup({ component: 'c_empty' });
    expect(within(panel()).getByTestId('component-no-candidates')).toBeTruthy();
    expect(within(panel()).queryByRole('button', { name: '추가' })).toBeNull();
  });
});

describe('컴포넌트 삭제', () => {
  it('is off with the instance count while instances use it', () => {
    setup();
    const button = within(panel()).getByRole<HTMLButtonElement>('button', {
      name: '컴포넌트 삭제',
    });
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('인스턴스 2곳에서 쓰는 중입니다');
  });

  it('removes an unused component and goes back to the page', async () => {
    const { store, user } = setup({ component: 'c_empty' });
    await user.click(within(panel()).getByRole('button', { name: '컴포넌트 삭제' }));
    expect(store.getState().doc.components.c_empty).toBeUndefined();
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(screen.queryByTestId('component-panel')).toBeNull();
  });

  it('shows a refused change as a sentence in the panel', async () => {
    const { store, user } = setup({ component: 'c_empty' });
    store.setState({
      dispatch: () => ({ ok: false, error: new OpError('COMPONENT_IN_USE', 'in use') }),
    });
    await user.click(within(panel()).getByRole('button', { name: '컴포넌트 삭제' }));
    const alert = within(panel()).getByRole('alert');
    expect(alert.textContent).toContain('컴포넌트를 지우지 못했습니다');
    expect(alert.textContent).toContain('in use');
    expect(store.getState().doc.components.c_empty).toBeDefined();
  });

  it('is off while the project is loading', () => {
    setup({ component: 'c_empty', allowed: false });
    expect(
      within(panel()).getByRole<HTMLButtonElement>('button', { name: '컴포넌트 삭제' }).disabled,
    ).toBe(true);
  });
});
