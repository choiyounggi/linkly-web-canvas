import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, CanvasNode, Op } from '@linkly/ir';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { detachErrorStore, extractDialogStore } from '../components/componentActions';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, text } from '../store/testDocument';
import { InspectorPanel } from './InspectorPanel';

const WIDGET: PaletteEntry = {
  pack: '@test/pack',
  name: 'Widget',
  category: 'test',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { variant: { type: 'enum', options: ['primary', 'ghost'], default: 'primary' } },
};

const instance = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'local', id: 'c_row' },
    layout: { mode: 'none' },
    style: { width: 200 },
    ...extra,
  });

/**
 * Page: root ─ inst1 (title overridden), inst2, lockedInst (locked), plain (text)
 * Component UserRow: cr (background #ffffff) ─ cr_t (text "Hi"), cr_w (Widget, variant primary)
 */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['inst1', 'inst2', 'lockedInst', 'plain'] }),
      inst1: instance('inst1', { props: { title: 'Over' } }),
      inst2: instance('inst2'),
      lockedInst: instance('lockedInst', { meta: { locked: true } }),
      plain: text('plain', 'Plain'),
      cr: frame('cr', { style: { background: '#ffffff' }, children: ['cr_t', 'cr_w'] }),
      cr_t: text('cr_t', 'Hi'),
      cr_w: frame('cr_w', {
        kind: 'instance',
        component: { source: 'pack', pack: '@test/pack', name: 'Widget' },
        props: { variant: 'primary' },
        layout: { mode: 'none' },
      }),
    },
    components: {
      c_row: {
        id: 'c_row',
        name: 'UserRow',
        root: 'cr',
        props: [
          { name: 'title', target: { node: 'cr_t', field: 'text' } },
          { name: 'bg', target: { node: 'cr', field: 'style.background' } },
          { name: 'kind', target: { node: 'cr_w', field: 'props.variant' } },
          { name: 'pad', target: { node: 'cr', field: 'style.paddingTop' } },
        ],
      },
    },
    tokens: {},
  };
}

function setup({ select = ['inst1'], allowed = true, doc = makeDoc() } = {}) {
  const store = createEditorStore({ doc });
  const dispatch = vi.fn(store.getState().dispatch);
  store.setState({ dispatch });
  canvasStore.setState({ palette: [WIDGET] });
  selectionStore.getState().select(select);
  render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={allowed}>
        <InspectorPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  return { store, dispatch, user: userEvent.setup() };
}

afterEach(() => {
  act(() => {
    selectionStore.getState().clear();
    extractDialogStore.getState().close();
    detachErrorStore.getState().clear();
    canvasStore.setState(initialCanvasState());
  });
});

const fieldEl = (key: string): HTMLElement => {
  const found = screen
    .queryAllByTestId('inspector-field')
    .find((element) => element.dataset['field'] === key);
  if (found === undefined) throw new Error(`no field ${key}`);
  return found;
};
const ops = (dispatch: ReturnType<typeof vi.fn>): Op[] =>
  dispatch.mock.calls.map((call) => call[0] as Op);
const resetButton = (key: string) =>
  within(fieldEl(key)).queryByRole('button', { name: /기본값으로/ });

describe('local instance section', () => {
  it('names the component, counts its instances and shows each exposed value', () => {
    setup();
    expect(screen.getByTestId('inspector-node-label').textContent).toBe('UserRow');
    expect(screen.getByTestId('inspector-component-name').textContent).toBe('UserRow');
    expect(screen.getByTestId('inspector-instance-count').textContent).toBe('인스턴스 3곳');
    // The override where there is one, else the component's own value.
    expect(within(fieldEl('props.title')).getByRole<HTMLTextAreaElement>('textbox').value).toBe(
      'Over',
    );
    expect(within(fieldEl('props.bg')).getByRole<HTMLInputElement>('textbox').value).toBe(
      '#ffffff',
    );
    expect(within(fieldEl('props.kind')).getByRole<HTMLSelectElement>('combobox').value).toBe(
      'primary',
    );
    // A pack-only props section does not appear for a local instance.
    expect(screen.queryByTestId('inspector-props-unknown')).toBeNull();
  });

  it('marks only overridden values, and 기본값으로 removes the override', async () => {
    const { dispatch, user, store } = setup();
    expect(fieldEl('props.title').dataset['overridden']).toBe('true');
    expect(fieldEl('props.bg').dataset['overridden']).toBeUndefined();
    expect(resetButton('props.bg')).toBeNull();
    await user.click(resetButton('props.title')!);
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'inst1', patch: { title: null } }]);
    expect(store.getState().doc.nodes.inst1!.props).toEqual({});
    expect(fieldEl('props.title').dataset['overridden']).toBeUndefined();
  });

  it('overrides text (⌘Enter), a color (Enter) and a pack prop with one setProps each', async () => {
    const { dispatch, user, store } = setup({ select: ['inst2'] });
    const title = within(fieldEl('props.title')).getByRole('textbox');
    await user.clear(title);
    await user.type(title, 'Hello{Meta>}{Enter}{/Meta}');
    const bg = within(fieldEl('props.bg')).getByRole('textbox');
    await user.clear(bg);
    await user.type(bg, '#ff0000{Enter}');
    await user.selectOptions(within(fieldEl('props.kind')).getByRole('combobox'), 'ghost');
    expect(ops(dispatch)).toEqual([
      { t: 'setProps', id: 'inst2', patch: { title: 'Hello' } },
      { t: 'setProps', id: 'inst2', patch: { bg: '#ff0000' } },
      { t: 'setProps', id: 'inst2', patch: { kind: 'ghost' } },
    ]);
    expect(store.getState().doc.nodes.inst2!.props).toEqual({
      title: 'Hello',
      bg: '#ff0000',
      kind: 'ghost',
    });
    expect(fieldEl('props.kind').dataset['overridden']).toBe('true');
  });

  it('refuses a bad color, and makes no op for the same value or an emptied value that was not overridden', async () => {
    const { dispatch, user } = setup({ select: ['inst2'] });
    const bg = within(fieldEl('props.bg')).getByRole('textbox');
    await user.clear(bg);
    await user.type(bg, 'red{Enter}');
    expect(bg.getAttribute('aria-invalid')).toBe('true');
    await user.clear(bg);
    await user.type(bg, '#ffffff{Enter}');
    await user.clear(bg);
    await user.type(bg, '{Enter}');
    expect(dispatch).not.toHaveBeenCalled();
    // A value this panel cannot edit says so instead of offering a field.
    expect(fieldEl('props.pad').textContent).toContain('여기서 고칠 수 없는 값입니다');
  });

  it('says so when the component exposes nothing, and names an unknown component', () => {
    const doc = makeDoc();
    doc.components.c_row = { ...doc.components.c_row!, props: [] };
    doc.nodes.ghost = instance('ghost', { component: { source: 'local', id: 'c_gone' } });
    doc.nodes.root = { ...doc.nodes.root!, children: [...doc.nodes.root!.children, 'ghost'] };
    setup({ doc });
    expect(screen.getByText('밖에서 바꿀 수 있는 값이 없습니다')).toBeTruthy();
    act(() => selectionStore.getState().select(['ghost']));
    expect(screen.getByTestId('inspector-props-unknown').textContent).toContain('c_gone');
  });
});

describe('variant values', () => {
  /** makeDoc with UserRow's axis size (sm, md, lg; default md); inst1 chooses lg. */
  const withSize = (): CanvasDocument => {
    const doc = makeDoc();
    doc.components['c_row'] = {
      ...doc.components['c_row']!,
      variants: [{ name: 'size', options: ['sm', 'md', 'lg'], default: 'md' }],
    };
    doc.nodes['inst1'] = { ...doc.nodes['inst1']!, props: { title: 'Over', size: 'lg' } };
    return doc;
  };
  const sizeSelect = () =>
    within(fieldEl('variant.size')).getByLabelText<HTMLSelectElement>('size');

  it('shows the chosen option, and 기본(<default>) for an instance without one', () => {
    setup({ doc: withSize() });
    expect(sizeSelect().value).toBe('lg');
    expect([...sizeSelect().options].map((option) => option.text)).toEqual([
      '기본(md)',
      'sm',
      'md',
      'lg',
    ]);
    act(() => selectionStore.getState().select(['inst2']));
    expect(sizeSelect().value).toBe('');
  });

  it('sets the value with setProps, and removes it with null for the default', async () => {
    const { dispatch, store, user } = setup({ doc: withSize() });
    await user.selectOptions(sizeSelect(), 'sm');
    await user.selectOptions(sizeSelect(), '');
    expect(ops(dispatch)).toEqual([
      { t: 'setProps', id: 'inst1', patch: { size: 'sm' } },
      { t: 'setProps', id: 'inst1', patch: { size: null } },
    ]);
    expect(store.getState().doc.nodes['inst1']!.props).toEqual({ title: 'Over' });
  });

  it('is off for a locked instance and while loading; no select without axes', () => {
    setup({ doc: withSize(), select: ['lockedInst'] });
    expect(sizeSelect().disabled).toBe(true);
    expect(sizeSelect().title).toBe('잠긴 인스턴스입니다');
    act(() => selectionStore.getState().select(['inst2']));
    expect(sizeSelect().disabled).toBe(false);
    cleanup();
    setup({ doc: withSize(), allowed: false });
    expect(sizeSelect().disabled).toBe(true);
    cleanup();
    setup();
    expect(screen.queryByTestId('instance-variants')).toBeNull();
  });
});

describe('분리', () => {
  it('replaces the instance with its tree in one dispatch and selects the new root', async () => {
    const { dispatch, user, store } = setup();
    await user.click(screen.getByRole('button', { name: '분리' }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    const { doc } = store.getState();
    expect(doc.nodes.inst1).toBeUndefined();
    const rootId = doc.nodes.root!.children[0]!;
    expect(selectionStore.getState().selected).toEqual([rootId]);
    const [first] = doc.nodes[rootId]!.children;
    expect(doc.nodes[first!]!.text).toBe('Over');
    // The instance's placement goes to the detached root.
    expect(doc.nodes[rootId]!.style).toMatchObject({ width: 200, background: '#ffffff' });
  });

  it('is off with its reason for a locked instance and while editing is off', () => {
    setup({ select: ['lockedInst'] });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '분리' });
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('잠긴 노드입니다');
    const describedBy = button.getAttribute('aria-describedby')!;
    expect(document.getElementById(describedBy)?.textContent).toBe('잠긴 노드입니다');
  });

  it('is off while the project is loading', () => {
    setup({ allowed: false });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '분리' }).disabled).toBe(true);
  });

  it('shows why it failed under the button, and the failure ⌘⌥B left for this instance', async () => {
    const { store, user, dispatch } = setup();
    // A drag holds a transaction open: 분리 is refused.
    expect(store.getState().beginTransaction('drag').ok).toBe(true);
    await user.click(screen.getByRole('button', { name: '분리' }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('분리하지 못했습니다');
    act(() => detachErrorStore.getState().clear());
    expect(screen.queryByRole('alert')).toBeNull();
    // The key path writes the same store.
    act(() => detachErrorStore.getState().report('inst1', { message: '잠긴 노드가 있습니다' }));
    expect(screen.getByRole('alert').textContent).toBe('잠긴 노드가 있습니다');
    // Another instance's failure is not shown here.
    act(() => {
      detachErrorStore.getState().clear();
      detachErrorStore.getState().report('lockedInst', { message: 'x' });
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('원본 편집', () => {
  it('shows the component’s original, and its 컴포넌트 panel above the instance', async () => {
    const { store, user } = setup();
    await user.click(screen.getByRole('button', { name: '원본 편집' }));
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'c_row' });
    expect(screen.getByTestId('component-panel')).toBeTruthy();
  });

  it('works on a locked instance: the lock is on the instance, not the component', async () => {
    const { store, user } = setup({ select: ['lockedInst'] });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '원본 편집' });
    expect(button.disabled).toBe(false);
    await user.click(button);
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'c_row' });
  });

  it('stays on the page while a drag holds a transaction open', async () => {
    const { store, user } = setup();
    expect(store.getState().beginTransaction('drag').ok).toBe(true);
    await user.click(screen.getByRole('button', { name: '원본 편집' }));
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(screen.queryByTestId('component-panel')).toBeNull();
  });
});

describe('컴포넌트로 만들기 button', () => {
  it('opens the dialog for one node and for several nodes', async () => {
    const { user } = setup({ select: ['plain'] });
    await user.click(screen.getByRole('button', { name: '컴포넌트로 만들기' }));
    expect(extractDialogStore.getState().request?.ids).toEqual(['plain']);
    act(() => {
      extractDialogStore.getState().close();
      selectionStore.getState().select(['plain', 'inst2']);
    });
    expect(screen.getByTestId('inspector-multi').textContent).toContain('2개 선택됨');
    await user.click(screen.getByRole('button', { name: '컴포넌트로 만들기' }));
    expect(extractDialogStore.getState().request?.ids).toEqual(['plain', 'inst2']);
  });

  it('is off with a tooltip and a described reason for a locked node or a page root', () => {
    setup({ select: ['lockedInst'] });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '컴포넌트로 만들기' });
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('잠긴 노드가 있습니다');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
      '잠긴 노드가 있습니다',
    );
    act(() => selectionStore.getState().select(['root']));
    expect(screen.getByTestId('extract-blocked').textContent).toBe(
      '페이지 맨 바깥 요소는 컴포넌트로 만들 수 없습니다',
    );
  });

  it('is off while the project is loading', () => {
    setup({ select: ['plain'], allowed: false });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '컴포넌트로 만들기' });
    expect(button.disabled).toBe(true);
    expect(button.title).toContain('불러오는');
  });
});
