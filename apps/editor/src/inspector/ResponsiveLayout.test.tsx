import type { Breakpoint, CanvasDocument, CanvasNode, Layout, Op } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame } from '../store/testDocument';
import { InspectorPanel } from './InspectorPanel';

const ROW: Extract<Layout, { mode: 'stack' }> = {
  mode: 'stack',
  direction: 'row',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};
const COLUMN = { ...ROW, direction: 'column' as const };

/**
 * root ─┬─ row (stack row; `rowExtra`) ─ a, b
 *       └─ fr (stack row, free on mobile) ─ c (x 10, y 10)
 */
function makeDoc(rowExtra: Partial<CanvasNode> = {}): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['row', 'fr'] }),
      row: frame('row', { layout: ROW, children: ['a', 'b'], ...rowExtra }),
      a: frame('a'),
      b: frame('b'),
      fr: frame('fr', {
        layout: ROW,
        responsiveLayout: { mobile: { mode: 'free' } },
        children: ['c'],
      }),
      c: frame('c', { style: { x: 10, y: 10 } }),
    },
    components: {},
    tokens: {},
  };
}

function setup({
  doc = makeDoc(),
  select = ['row'],
  breakpoint = 'mobile' as Breakpoint,
}: { doc?: CanvasDocument; select?: string[]; breakpoint?: Breakpoint } = {}) {
  const store = createEditorStore({ doc });
  const dispatch = vi.fn(store.getState().dispatch);
  store.setState({ dispatch, breakpoint });
  selectionStore.getState().select(select);
  render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={true}>
        <InspectorPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  return { store, dispatch, user: userEvent.setup() };
}

afterEach(() => {
  act(() => {
    selectionStore.getState().clear();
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
const hasField = (key: string) =>
  screen.queryAllByTestId('inspector-field').some((element) => element.dataset['field'] === key);
const select = (key: string) => within(fieldEl(key)).getByRole('combobox') as HTMLSelectElement;
const noteOf = (key: string) => within(fieldEl(key)).queryByTestId('override-note')?.textContent;
const resetOf = (key: string) => within(fieldEl(key)).queryByRole('button', { name: /기본값으로/ });
const ops = (dispatch: ReturnType<typeof vi.fn>): Op[] =>
  dispatch.mock.calls.map((call) => call[0] as Op);
const clearButton = () => screen.queryByRole('button', { name: /레이아웃 해제/ });

describe('layout on a breakpoint', () => {
  it('Mobile: a direction change goes to the mobile layer and is marked Mobile에서 바꿈', async () => {
    const { store, dispatch, user } = setup();
    expect(fieldEl('layout.direction').dataset['overridden']).toBeUndefined();
    await user.selectOptions(select('layout.direction'), 'column');
    expect(ops(dispatch)).toEqual([{ t: 'setLayout', id: 'row', bp: 'mobile', layout: COLUMN }]);
    const row = store.getState().doc.nodes['row']!;
    expect(row.layout).toEqual(ROW);
    expect(row.responsiveLayout).toEqual({ mobile: COLUMN });
    expect(select('layout.direction').value).toBe('column');
    expect(fieldEl('layout.direction').dataset['overridden']).toBe('true');
    expect(noteOf('layout.direction')).toBe('Mobile에서 바꿈');
    // Only the field that differs is marked.
    expect(fieldEl('layout.align').dataset['overridden']).toBeUndefined();
    expect(clearButton()?.textContent).toBe('Mobile 레이아웃 해제');
  });

  it('a field reset puts back only that field; the last one removes the layer', async () => {
    const doc = makeDoc({ responsiveLayout: { mobile: { ...COLUMN, gap: 8 } } });
    const { store, dispatch, user } = setup({ doc });
    expect(noteOf('layout.gap')).toBe('Mobile에서 바꿈');
    await user.click(resetOf('layout.direction')!);
    expect(ops(dispatch)[0]).toEqual({
      t: 'setLayout',
      id: 'row',
      bp: 'mobile',
      layout: { ...ROW, gap: 8 },
    });
    expect(resetOf('layout.direction')).toBeNull();
    await user.click(resetOf('layout.gap')!);
    expect(ops(dispatch)[1]).toEqual({ t: 'setLayout', id: 'row', bp: 'mobile', layout: null });
    expect('responsiveLayout' in store.getState().doc.nodes['row']!).toBe(false);
    expect(clearButton()).toBeNull();
  });

  it('the mode reset and the 레이아웃 해제 button remove the whole layer', async () => {
    const grid: Layout = { mode: 'grid', columns: '1fr', rowGap: 0, columnGap: 0 };
    const { store, dispatch, user } = setup({
      doc: makeDoc({ responsiveLayout: { mobile: grid } }),
    });
    expect(noteOf('layout.mode')).toBe('Mobile에서 바꿈');
    // A grid over a stack: the grid fields have nothing below to differ from.
    expect(fieldEl('layout.columns').dataset['overridden']).toBeUndefined();
    await user.click(resetOf('layout.mode')!);
    expect(ops(dispatch)).toEqual([{ t: 'setLayout', id: 'row', bp: 'mobile', layout: null }]);
    expect(select('layout.mode').value).toBe('stack');

    act(() => {
      store.getState().dispatch({ t: 'setLayout', id: 'row', bp: 'mobile', layout: grid });
    });
    await user.click(clearButton()!);
    expect(ops(dispatch).at(-1)).toEqual({ t: 'setLayout', id: 'row', bp: 'mobile', layout: null });
    expect(store.getState().doc.nodes['row']?.responsiveLayout).toBeUndefined();
  });

  it('switching Mobile back to the mode below takes the layout below (no layer)', async () => {
    const { dispatch, user } = setup({
      doc: makeDoc({ responsiveLayout: { mobile: { mode: 'free' } } }),
    });
    await user.selectOptions(select('layout.mode'), 'stack');
    expect(ops(dispatch)).toEqual([{ t: 'setLayout', id: 'row', bp: 'mobile', layout: null }]);
  });

  it('Desktop edits the base layout and marks nothing, even with a mobile layer', async () => {
    const { store, dispatch, user } = setup({
      doc: makeDoc({ responsiveLayout: { mobile: COLUMN } }),
      breakpoint: 'desktop',
    });
    expect(select('layout.direction').value).toBe('row');
    expect(noteOf('layout.direction')).toBeUndefined();
    expect(clearButton()).toBeNull();
    await user.selectOptions(select('layout.justify'), 'center');
    expect(ops(dispatch)).toEqual([
      { t: 'setLayout', id: 'row', layout: { ...ROW, justify: 'center' } },
    ]);
    expect(store.getState().doc.nodes['row']?.responsiveLayout).toEqual({ mobile: COLUMN });
  });

  it('on Mobile the layout below is the tablet layer', async () => {
    const { dispatch, user } = setup({
      doc: makeDoc({ responsiveLayout: { tablet: COLUMN } }),
    });
    expect(select('layout.direction').value).toBe('column');
    expect(noteOf('layout.direction')).toBeUndefined();
    expect(clearButton()).toBeNull();
    await user.selectOptions(select('layout.direction'), 'row');
    expect(ops(dispatch)).toEqual([{ t: 'setLayout', id: 'row', bp: 'mobile', layout: ROW }]);
    expect(noteOf('layout.direction')).toBe('Mobile에서 바꿈');
  });

  it('Tablet marks its own layer Tablet에서 바꿈', () => {
    setup({ doc: makeDoc({ responsiveLayout: { tablet: COLUMN } }), breakpoint: 'tablet' });
    expect(noteOf('layout.direction')).toBe('Tablet에서 바꿈');
    expect(clearButton()?.textContent).toBe('Tablet 레이아웃 해제');
  });

  it('offers none only on Desktop and only without breakpoint layouts', () => {
    const options = () => [...select('layout.mode').options].map((option) => option.value);
    const leaf = { children: [] as string[] };
    const { store } = setup({ doc: makeDoc(leaf), breakpoint: 'desktop' });
    expect(options()).toEqual(['stack', 'grid', 'free', 'none']);
    act(() => store.setState({ breakpoint: 'mobile' }));
    expect(options()).toEqual(['stack', 'grid', 'free']);
    act(() => {
      store.getState().dispatch({ t: 'setLayout', id: 'row', bp: 'mobile', layout: COLUMN });
      store.setState({ breakpoint: 'desktop' });
    });
    expect(options()).toEqual(['stack', 'grid', 'free']);
  });

  it('refuses a bad gap with a message and writes nothing', async () => {
    const { dispatch, user } = setup();
    const input = within(fieldEl('layout.gap')).getByRole('textbox');
    await user.clear(input);
    await user.type(input, '-4{Enter}');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(ops(dispatch)).toEqual([]);
  });
});

describe('free parent on a breakpoint', () => {
  it('shows X / Y only where the parent is free, and writes them to that layer', async () => {
    const { dispatch, user, store } = setup({ select: ['c'] });
    expect(hasField('style.x')).toBe(true);
    const x = within(fieldEl('style.x')).getByRole('textbox');
    await user.clear(x);
    await user.type(x, '40{Enter}');
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'c', bp: 'mobile', patch: { x: 40 } }]);
    act(() => store.setState({ breakpoint: 'desktop' }));
    expect(hasField('style.x')).toBe(false);
  });
});

describe('a node with no layout on desktop', () => {
  const docWithNone = () => {
    const doc = makeDoc();
    doc.nodes['a'] = frame('a', { layout: { mode: 'none' } });
    return doc;
  };

  it('Mobile: shows 없음 locked, says where to change it, and sends nothing', async () => {
    const { dispatch, user } = setup({ doc: docWithNone(), select: ['a'] });
    const mode = select('layout.mode');
    expect(mode.disabled).toBe(true);
    expect(mode.value).toBe('none');
    expect(mode.selectedOptions[0]?.textContent).toBe('없음');
    expect(within(fieldEl('layout.mode')).getByTestId('field-note').textContent).toBe(
      '배치 없음은 Desktop에서 바꿉니다',
    );
    await user.selectOptions(mode, 'stack');
    expect(dispatch).not.toHaveBeenCalled();
    expect(select('layout.mode').value).toBe('none');
    expect(hasField('layout.direction')).toBe(false);
  });

  it('Desktop: the same select stays editable with no note', () => {
    setup({ doc: docWithNone(), select: ['a'], breakpoint: 'desktop' });
    expect(select('layout.mode').disabled).toBe(false);
    expect(within(fieldEl('layout.mode')).queryByTestId('field-note')).toBeNull();
  });
});

describe('outside-parent warning', () => {
  const warning = () => screen.queryByTestId('outside-parent-warning');

  it('sits once, right under the node name and kind, above every section', () => {
    act(() => canvasStore.setState({ rects: rects({ x: 80, y: 10 }) }));
    setup({ select: ['c'] });
    expect(screen.getAllByTestId('outside-parent-warning')).toHaveLength(1);
    const head = warning()?.closest('header');
    expect(head?.contains(screen.getByTestId('inspector-node-label'))).toBe(true);
    expect(warning()?.previousElementSibling?.textContent).toBe('프레임');
    // Nothing in the style section any more.
    const style = screen.getByRole('region', { name: '스타일' });
    expect(within(style).queryByTestId('outside-parent-warning')).toBeNull();
  });
  const rects = (c: { x: number; y: number }) => ({
    fr: { x: 0, y: 0, width: 100, height: 100 },
    c: { ...c, width: 50, height: 50 },
  });

  it('says the node left its free parent, naming the screen size', () => {
    act(() => canvasStore.setState({ rects: rects({ x: 80, y: 10 }) }));
    setup({ select: ['c'] });
    expect(warning()?.getAttribute('role')).toBe('status');
    expect(warning()?.textContent).toBe(
      '부모 프레임 밖으로 나갔습니다. Mobile에서 잘리거나 겹쳐 보일 수 있습니다',
    );
  });

  it('says nothing while the node is inside', () => {
    act(() => canvasStore.setState({ rects: rects({ x: 10, y: 10 }) }));
    setup({ select: ['c'] });
    expect(warning()).toBeNull();
  });

  it('says nothing where the parent is a stack, or before the boxes are measured', () => {
    act(() => canvasStore.setState({ rects: rects({ x: 80, y: 10 }) }));
    const { store } = setup({ select: ['c'], breakpoint: 'desktop' });
    expect(warning()).toBeNull();
    act(() => {
      store.setState({ breakpoint: 'mobile' });
      canvasStore.setState({ rects: {} });
    });
    expect(warning()).toBeNull();
  });
});
