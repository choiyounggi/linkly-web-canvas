import type { CanvasDocument, NodeId } from '@linkly/ir';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { componentDocument } from '../canvas/componentTestDocument';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, smallDocument, wideDocument } from '../store/testDocument';
import { LayersPanel } from './LayersPanel';

/**
 * smallDocument rows, all expanded:   y 0–28 a · 28–56 a1 · 56–84 b · 84–112 label
 * (jsdom has no layout, so a pointer's clientY is its y inside the tree.)
 */
const setup = ({
  doc = smallDocument(),
  allowed = true,
}: { doc?: CanvasDocument; allowed?: boolean } = {}) => {
  const store = createEditorStore({ doc });
  const dispatch = vi.spyOn(store.getState(), 'dispatch');
  const view = render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={allowed}>
        <LayersPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  const row = (id: NodeId) => {
    const element = view.container.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (element === null) throw new Error(`no row for ${id}`);
    return element;
  };
  const children = (id: NodeId) => store.getState().doc.nodes[id]?.children;
  const meta = (id: NodeId) => store.getState().doc.nodes[id]?.meta;
  return { store, dispatch, row, children, meta, user: userEvent.setup() };
};

const rowIds = () => screen.queryAllByTestId('layer-row').map((row) => row.dataset['nodeId']);
const indicator = () => screen.queryByTestId('layer-drop-indicator');

/** Presses on `element` at `fromY`, moves to `toY` and, unless `release` is false, lets go. */
function drag(element: HTMLElement, fromY: number, toY: number, release = true) {
  fireEvent.pointerDown(element, { pointerId: 1, button: 0, clientY: fromY });
  fireEvent.pointerMove(element, { pointerId: 1, buttons: 1, clientY: toY });
  if (release) fireEvent.pointerUp(element, { pointerId: 1, clientY: toY });
}

beforeEach(() => {
  selectionStore.setState({ selected: [], hovered: null, editingText: null });
});

describe('LayersPanel states', () => {
  it('shows the tree from the root children down, without the root itself', () => {
    const { row } = setup();
    const tree = screen.getByRole('tree', { name: '레이어' });
    expect(tree.dataset['keymapScope']).toBe('selection');
    expect(rowIds()).toEqual(['a', 'a1', 'b', 'label']);
    expect(row('a').getAttribute('aria-level')).toBe('1');
    expect(row('a').getAttribute('aria-expanded')).toBe('true');
    expect(row('a1').getAttribute('aria-level')).toBe('2');
    expect(row('a1').style.paddingLeft).toBe('12px');
    // Each row sits at index × 28px.
    expect(row('a').style.top).toBe('0px');
    expect(row('a1').style.top).toBe('28px');
    expect(row('label').style.top).toBe('84px');
    expect(row('b').hasAttribute('aria-expanded')).toBe(false);
    expect(within(row('label')).getByText('Hello')).toBeTruthy();
    expect(within(row('a')).getByRole('button', { name: '접기' })).toBeTruthy();
    expect(screen.queryByTestId('layers-empty')).toBeNull();
  });

  it('shows the empty state when the page root has no children', () => {
    const doc = smallDocument();
    doc.nodes.root = frame('root');
    setup({ doc });
    expect(screen.getByTestId('layers-empty').textContent).toContain('아직 요소가 없습니다');
    expect(screen.queryByRole('tree')).toBeNull();
  });

  it('says there is no page when the document has none', () => {
    setup({ doc: { ...smallDocument(), pages: {} } });
    expect(screen.getByTestId('layers-empty').textContent).toContain('페이지가 없습니다');
  });

  it('opens a 1000-node tree with fewer than 60 rows in the DOM and shows later rows on scroll', () => {
    setup({ doc: wideDocument(50, 19) });
    const tree = screen.getByRole('tree');
    expect((tree.firstElementChild as HTMLElement).style.height).toBe(`${1000 * 28}px`);
    expect(screen.getAllByTestId('layer-row').length).toBeLessThan(60);
    expect(rowIds()).not.toContain('g37_l11');

    // Row 37 × 20 + 1 + 11 = 752.
    act(() => {
      tree.scrollTop = 752 * 28;
      fireEvent.scroll(tree);
    });

    expect(rowIds()).toContain('g37_l11');
    expect(screen.getAllByTestId('layer-row').length).toBeLessThan(60);
  });

  it('collapses and expands with the row button', async () => {
    const { row, user } = setup();
    await user.click(within(row('a')).getByRole('button', { name: '접기' }));
    expect(rowIds()).toEqual(['a', 'b', 'label']);
    expect(row('a').getAttribute('aria-expanded')).toBe('false');
    await user.click(within(row('a')).getByRole('button', { name: '펼치기' }));
    expect(rowIds()).toEqual(['a', 'a1', 'b', 'label']);
  });
});

describe('LayersPanel drag to reorder', () => {
  it('sends one move op and puts the node lower in the same parent at the right index', () => {
    const { dispatch, row, children } = setup();
    drag(row('a'), 14, 84 + 20, false);
    expect(indicator()?.dataset['kind']).toBe('line');

    fireEvent.pointerUp(row('a'), { pointerId: 1, clientY: 104 });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ t: 'move', id: 'a', parent: 'root', index: 2 });
    expect(children('root')).toEqual(['b', 'label', 'a']);
    expect(indicator()).toBeNull();
  });

  it('drops into the middle of a container as its last child', () => {
    const { dispatch, row, children } = setup();
    drag(row('label'), 98, 14);
    expect(dispatch).toHaveBeenCalledWith({ t: 'move', id: 'label', parent: 'a', index: 1 });
    expect(children('a')).toEqual(['a1', 'label']);
  });

  it('moves only the dragged row when several rows are selected', () => {
    const { dispatch, row, children } = setup();
    act(() => selectionStore.getState().select(['b', 'label']));
    drag(row('label'), 98, 2);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(children('root')).toEqual(['label', 'a', 'b']);
  });

  it('refuses a drop onto the node’s own descendant: no op and no indicator', () => {
    const { dispatch, row, children } = setup();
    drag(row('a'), 14, 28 + 14, false);
    expect(indicator()).toBeNull();
    expect(screen.getByRole('tree').dataset['drop']).toBe('forbidden');

    fireEvent.pointerUp(row('a'), { pointerId: 1, clientY: 42 });

    expect(dispatch).not.toHaveBeenCalled();
    expect(children('a')).toEqual(['a1']);
    expect(screen.getByRole('tree').dataset['drop']).toBeUndefined();
  });

  it('drops before or after a layout-none node, never inside it', () => {
    const { dispatch, row } = setup();
    drag(row('a'), 14, 84 + 12, false);
    expect(indicator()?.dataset['kind']).toBe('line');
    fireEvent.pointerUp(row('a'), { pointerId: 1, clientY: 96 });
    expect(dispatch).toHaveBeenCalledWith({ t: 'move', id: 'a', parent: 'root', index: 1 });
  });

  it('does not start a drag for 4px or less, and a same-place drop sends nothing', () => {
    const { dispatch, row } = setup();
    drag(row('b'), 60, 64, false);
    expect(indicator()).toBeNull();
    fireEvent.pointerUp(row('b'), { pointerId: 1, clientY: 64 });
    // b → before label is where b already is.
    drag(row('b'), 60, 84 + 2);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('ends a press whose button was released out of sight instead of dragging later', () => {
    const { dispatch, row } = setup();
    fireEvent.pointerDown(row('a'), { pointerId: 1, button: 0, clientY: 14 });
    fireEvent.pointerMove(row('b'), { pointerId: 1, buttons: 0, clientY: 104 });
    fireEvent.pointerMove(row('b'), { pointerId: 1, buttons: 1, clientY: 104 });
    expect(indicator()).toBeNull();
    fireEvent.pointerUp(row('b'), { pointerId: 1, clientY: 104 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('cancels the drag with Escape', () => {
    const { dispatch, row } = setup();
    drag(row('a'), 14, 104, false);
    expect(indicator()).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(indicator()).toBeNull();
    fireEvent.pointerUp(row('a'), { pointerId: 1, clientY: 104 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not drag, rename, hide or lock when editing is not allowed, but still selects', async () => {
    const { dispatch, row, user } = setup({ allowed: false });
    drag(row('a'), 14, 104);
    expect(indicator()).toBeNull();

    await user.dblClick(within(row('b')).getByText('Stack'));
    expect(screen.queryByRole('textbox')).toBeNull();
    row('b').focus();
    await user.keyboard('{F2}{Alt>}{ArrowDown}{/Alt}');
    expect(screen.queryByRole('textbox')).toBeNull();

    const hide = within(row('b')).getByRole('button', { name: '숨기기' }) as HTMLButtonElement;
    expect(hide.disabled).toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
    expect(selectionStore.getState().selected).toEqual(['b']);
  });
});

describe('LayersPanel keyboard', () => {
  it('moves focus with the arrow keys, Home and End, and selects with Space', async () => {
    const { row, user } = setup();
    row('a').focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(row('a1'));
    expect(row('a1').tabIndex).toBe(0);
    expect(row('a').tabIndex).toBe(-1);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(row('label'));
    await user.keyboard('{Home}{ArrowUp}');
    expect(document.activeElement).toBe(row('a'));
    await user.keyboard(' ');
    expect(selectionStore.getState().selected).toEqual(['a']);
  });

  it('collapses and expands with ←/→, and moves to the parent and first child', async () => {
    const { row, user } = setup();
    row('a1').focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(row('a'));
    await user.keyboard('{ArrowLeft}');
    expect(rowIds()).toEqual(['a', 'b', 'label']);
    await user.keyboard('{ArrowRight}');
    expect(rowIds()).toEqual(['a', 'a1', 'b', 'label']);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(row('a1'));
  });

  it('moves a node one place with Alt+↓ as one move op, and ignores Alt+↑ at the top', async () => {
    const { dispatch, row, children, user } = setup();
    row('a').focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(dispatch).not.toHaveBeenCalled();

    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ t: 'move', id: 'a', parent: 'root', index: 1 });
    expect(children('root')).toEqual(['b', 'a', 'label']);
    expect(document.activeElement).toBe(row('a'));
  });

  it('ignores Alt+↓ on the last of its siblings', async () => {
    const { dispatch, row, user } = setup();
    row('label').focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    row('a1').focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('marks handled keys as handled and leaves Delete to the canvas keymap', () => {
    const { row } = setup();
    expect(fireEvent.keyDown(row('a'), { key: 'ArrowDown' })).toBe(false);
    expect(fireEvent.keyDown(row('a1'), { key: 'Delete' })).toBe(true);
  });
});

describe('LayersPanel focus when the focused row goes away', () => {
  const remove = (store: ReturnType<typeof setup>['store'], id: NodeId) =>
    act(() => store.getState().dispatch({ t: 'remove', id }));

  it('moves focus to the row now at that place, and the arrow keys keep working', async () => {
    const { store, row, user } = setup();
    row('a1').focus();
    remove(store, 'a1');
    expect(rowIds()).toEqual(['a', 'b', 'label']);
    expect(document.activeElement).toBe(row('b'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(row('label'));
  });

  it('moves focus to the last row when the last row goes, then to the empty state', () => {
    const { store, row } = setup();
    row('label').focus();
    remove(store, 'label');
    expect(document.activeElement).toBe(row('b'));
    remove(store, 'b');
    expect(document.activeElement).toBe(row('a1'));
    remove(store, 'a');
    const empty = screen.getByTestId('layers-empty');
    expect(empty.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(empty);
  });

  it('leaves focus alone when it is outside the tree', () => {
    const { store, row } = setup();
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      row('a1').focus();
      outside.focus();
      remove(store, 'a1');
      expect(document.activeElement).toBe(outside);
      remove(store, 'a');
      remove(store, 'b');
      remove(store, 'label');
      expect(screen.getByTestId('layers-empty')).toBeTruthy();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
});

describe('LayersPanel rename', () => {
  it('renames on double click with the text selected, and Enter commits setMeta', async () => {
    const { dispatch, row, meta, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    const input = screen.getByRole('textbox', { name: '레이어 이름' }) as HTMLInputElement;
    expect(input.value).toBe('Stack');
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);

    await user.keyboard('  Header  {Enter}');

    expect(dispatch).toHaveBeenCalledWith({ t: 'setMeta', id: 'b', patch: { name: 'Header' } });
    expect(meta('b')?.name).toBe('Header');
    expect(within(row('b')).getByText('Header')).toBeTruthy();
    expect(document.activeElement).toBe(row('b'));
  });

  it('clears the name with an empty value, back to the default name', async () => {
    const doc = smallDocument();
    doc.nodes.b = frame('b', { meta: { name: 'Header' } });
    const { dispatch, row, meta, user } = setup({ doc });
    row('b').focus();
    await user.keyboard('{F2}');
    await user.clear(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(dispatch).toHaveBeenCalledWith({ t: 'setMeta', id: 'b', patch: { name: null } });
    expect(meta('b')?.name).toBeUndefined();
    expect(within(row('b')).getByText('Stack')).toBeTruthy();
  });

  it('commits on blur and sends nothing for an unchanged name', async () => {
    const { dispatch, row, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    await user.click(row('label'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('cancels with Escape and sends no op', async () => {
    const { dispatch, row, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    await user.keyboard('Other{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(within(row('b')).getByText('Stack')).toBeTruthy();
  });

  it('cuts names longer than 64 characters', async () => {
    const { dispatch, row, meta, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.maxLength).toBe(64);
    // A pasted or scripted value can bypass maxLength; the commit cuts it too.
    fireEvent.change(input, { target: { value: 'x'.repeat(80) } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(meta('b')?.name).toBe('x'.repeat(64));
  });

  it.each([
    [
      'cuts after the 64th character, never inside an emoji',
      'x'.repeat(63) + '😀😀',
      'x'.repeat(63) + '😀',
    ],
    [
      'drops a joined emoji past the 64th character whole',
      'x'.repeat(63) + '😀👨‍👩‍👧‍👦',
      'x'.repeat(63) + '😀',
    ],
    [
      'keeps a joined emoji that is the 64th character whole',
      'x'.repeat(63) + '👨‍👩‍👧‍👦y',
      'x'.repeat(63) + '👨‍👩‍👧‍👦',
    ],
    ['keeps 64 Korean characters as they are', '가'.repeat(64), '가'.repeat(64)],
  ])('%s', async (_, typed, saved) => {
    const { row, meta, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(meta('b')?.name).toBe(saved);
  });

  it('keeps the tree keys out of the field while typing', async () => {
    const { dispatch, row, user } = setup();
    await user.dblClick(within(row('b')).getByText('Stack'));
    await user.keyboard('{ArrowDown}{Home} ');
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(selectionStore.getState().selected).toEqual(['b']);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('LayersPanel hide and lock', () => {
  it('hides with hidden: true, shows again by deleting the key, without changing the selection', async () => {
    const { dispatch, row, meta, user } = setup();
    act(() => selectionStore.getState().select(['label']));
    await user.click(within(row('a')).getByRole('button', { name: '숨기기' }));

    expect(dispatch).toHaveBeenLastCalledWith({ t: 'setMeta', id: 'a', patch: { hidden: true } });
    expect(meta('a')?.hidden).toBe(true);
    const show = within(row('a')).getByRole('button', { name: '보이기' });
    expect(show.getAttribute('aria-pressed')).toBe('true');
    // The child is hidden through its parent: dimmed, its own button not pressed.
    expect(row('a1').dataset['hidden']).toBe('true');
    expect(within(row('a1')).getByRole('button', { name: '숨기기' })).toBeTruthy();

    await user.click(show);

    expect(dispatch).toHaveBeenLastCalledWith({ t: 'setMeta', id: 'a', patch: { hidden: null } });
    expect(meta('a') === undefined || !('hidden' in meta('a')!)).toBe(true);
    expect(row('a1').dataset['hidden']).toBeUndefined();
    expect(selectionStore.getState().selected).toEqual(['label']);
  });

  it('locks and unlocks, marking the locked node’s children with a lock', async () => {
    const { dispatch, row, meta, user } = setup();
    await user.click(within(row('a')).getByRole('button', { name: '잠그기' }));
    expect(dispatch).toHaveBeenLastCalledWith({ t: 'setMeta', id: 'a', patch: { locked: true } });
    expect(meta('a')?.locked).toBe(true);
    expect(within(row('a1')).getByTitle('상위 요소가 잠겨 있음')).toBeTruthy();

    await user.click(within(row('a')).getByRole('button', { name: '잠금 해제' }));
    expect(dispatch).toHaveBeenLastCalledWith({ t: 'setMeta', id: 'a', patch: { locked: null } });
    expect(within(row('a1')).queryByTitle('상위 요소가 잠겨 있음')).toBeNull();
  });
});

describe('LayersPanel selection', () => {
  it('replaces on click and toggles with ⌘ or Ctrl', async () => {
    const { row, user } = setup();
    await user.click(row('a'));
    expect(selectionStore.getState().selected).toEqual(['a']);
    expect(row('a').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Meta>}');
    await user.click(row('b'));
    await user.keyboard('{/Meta}');
    expect(selectionStore.getState().selected).toEqual(['a', 'b']);
    await user.keyboard('{Control>}');
    await user.click(row('a'));
    await user.keyboard('{/Control}');
    expect(selectionStore.getState().selected).toEqual(['b']);
  });

  it('selects the visible rows from the primary selection to a Shift-clicked row', async () => {
    const { row, user } = setup();
    await user.click(row('label'));
    await user.keyboard('{Shift>}');
    await user.click(row('a1'));
    await user.keyboard('{/Shift}');
    // The primary selection (last) stays where the range started.
    expect(selectionStore.getState().selected).toEqual(['a1', 'b', 'label']);
    expect(row('a').getAttribute('aria-selected')).toBe('false');
  });

  it('selects locked and hidden nodes too', async () => {
    const doc = smallDocument();
    doc.nodes.b = frame('b', { meta: { locked: true, hidden: true } });
    const { row, user } = setup({ doc });
    await user.click(row('b'));
    expect(selectionStore.getState().selected).toEqual(['b']);
  });

  it('opens the ancestors of a node selected on the canvas and makes its row tabbable', async () => {
    const { row, user } = setup();
    await user.click(within(row('a')).getByRole('button', { name: '접기' }));
    expect(rowIds()).not.toContain('a1');

    act(() => selectionStore.getState().select(['a1']));

    expect(rowIds()).toContain('a1');
    expect(row('a1').getAttribute('aria-selected')).toBe('true');
    expect(row('a1').tabIndex).toBe(0);
  });

  it('scrolls a far node selected on the canvas into the rendered rows', () => {
    setup({ doc: wideDocument(50, 19) });
    expect(rowIds()).not.toContain('g45_l3');
    act(() => selectionStore.getState().select(['g45_l3']));
    expect(rowIds()).toContain('g45_l3');
    expect(screen.getByRole('tree').scrollTop).toBeGreaterThan(0);
  });

  it('reports the hovered row to the selection store and clears it on leave', () => {
    const { row } = setup();
    fireEvent.pointerEnter(row('b'));
    expect(selectionStore.getState().hovered).toBe('b');
    expect(row('b').dataset['hovered']).toBe('true');
    fireEvent.pointerLeave(row('b'));
    expect(selectionStore.getState().hovered).toBeNull();
  });
});

describe('local instance rows', () => {
  /** smallDocument plus two instances of component UserRow (root cr ─ cr_t, not on the page). */
  const withInstances = (): CanvasDocument => {
    const doc = smallDocument();
    const instance = (id: string, name?: string) =>
      frame(id, {
        kind: 'instance',
        component: { source: 'local', id: 'c_row' },
        layout: { mode: 'none' },
        ...(name !== undefined && { meta: { name } }),
      });
    doc.nodes.i1 = instance('i1');
    doc.nodes.i2 = instance('i2', 'Header row');
    doc.nodes.ghost = frame('ghost', {
      kind: 'instance',
      component: { source: 'local', id: 'c_gone' },
      layout: { mode: 'none' },
    });
    doc.nodes.cr = frame('cr', { children: ['cr_t'] });
    doc.nodes.cr_t = frame('cr_t', { kind: 'text', text: 'Inside', layout: { mode: 'none' } });
    doc.nodes.root = frame('root', { children: ['a', 'i1', 'i2', 'ghost'] });
    doc.components = { c_row: { id: 'c_row', name: 'UserRow', root: 'cr', props: [] } };
    return doc;
  };

  it('shows the component icon, the component name as the label, and no expand arrow', () => {
    const { row } = setup({ doc: withInstances() });
    expect(within(row('i1')).getByTestId('layer-component-icon')).toBeTruthy();
    expect(within(row('i1')).getByText('UserRow')).toBeTruthy();
    expect(within(row('i1')).queryByRole('button', { name: /펼치기|접기/ })).toBeNull();
    expect(row('i1').hasAttribute('aria-expanded')).toBe(false);
    // An unnamed instance is called by its component name already: it is not repeated.
    expect(within(row('i1')).queryByTestId('layer-component-name')).toBeNull();
    expect(within(row('a')).queryByTestId('layer-component-icon')).toBeNull();
  });

  it('puts the component name after an instance’s own name, dimmed', () => {
    const { row } = setup({ doc: withInstances() });
    expect(within(row('i2')).getByText('Header row', { exact: false })).toBeTruthy();
    expect(within(row('i2')).getByTestId('layer-component-name').textContent?.trim()).toBe(
      'UserRow',
    );
  });

  it('keeps the component tree out of the layers, and shows an unknown component by its id', () => {
    const { row } = setup({ doc: withInstances() });
    expect(rowIds()).toEqual(['a', 'a1', 'i1', 'i2', 'ghost']);
    expect(rowIds()).not.toContain('cr_t');
    expect(within(row('ghost')).queryByTestId('layer-component-icon')).toBeNull();
    expect(within(row('ghost')).getByText('c_gone')).toBeTruthy();
  });

  it('does not store the component name as the instance’s own name on a rename that keeps it', async () => {
    const { row, user, dispatch } = setup({ doc: withInstances() });
    await user.dblClick(within(row('i1')).getByText('UserRow'));
    await user.keyboard('{Enter}');
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('LayersPanel on a component original', () => {
  it('shows the component tree under "<name> 원본", its root as the top row', () => {
    const { store, row } = setup({ doc: componentDocument() });
    expect(screen.queryByTestId('layers-surface')).toBeNull();
    expect(rowIds()).toEqual(['inst1', 'inst2', 'btn', 'label']);
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    expect(screen.getByTestId('layers-surface').textContent).toBe('UserRow 원본');
    expect(rowIds()).toEqual(['row', 'name', 'box', 'inner']);
    expect(row('row').getAttribute('aria-level')).toBe('1');
    expect(row('name').getAttribute('aria-level')).toBe('2');
  });

  it('selects the root from its row, which has no hide or lock button and does not drag', async () => {
    const { store, row, user, dispatch, children } = setup({ doc: componentDocument() });
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    await user.click(row('row'));
    expect(selectionStore.getState().selected).toEqual(['row']);
    expect(within(row('row')).queryByRole('button', { name: '숨기기' })).toBeNull();
    expect(within(row('row')).queryByRole('button', { name: '잠그기' })).toBeNull();
    expect(within(row('name')).getByRole('button', { name: '잠그기' })).toBeDefined();
    // Dragging the root row onto the last row: no move.
    drag(row('row'), 10, 100);
    // Dragging a child onto the root row's top edge: it goes into the root, never beside it.
    drag(row('inner'), 90, 2);
    expect(dispatch.mock.calls.map(([op]) => op)).toEqual([
      { t: 'move', id: 'inner', parent: 'row', index: 2 },
    ]);
    expect(children('row')).toEqual(['name', 'box', 'inner']);
  });

  it('goes back to the page tree when the original is left or its component removed', () => {
    const { store } = setup({ doc: componentDocument() });
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    act(() => void store.getState().setSurface({ kind: 'page' }));
    expect(screen.queryByTestId('layers-surface')).toBeNull();
    expect(rowIds()).toEqual(['inst1', 'inst2', 'btn', 'label']);
    // A component that does not exist is refused: the page stays.
    act(() => void store.getState().setSurface({ kind: 'component', id: 'ghost' }));
    expect(rowIds()).toEqual(['inst1', 'inst2', 'btn', 'label']);
  });

  it('shows only the root row, no empty state, for an original whose root has no children', () => {
    const doc = componentDocument();
    doc.nodes['row'] = frame('row');
    doc.components['cmp_row'] = { ...doc.components['cmp_row']!, props: [] };
    for (const id of ['name', 'box', 'inner']) delete doc.nodes[id];
    const { store } = setup({ doc });
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    expect(screen.getByTestId('layers-surface').textContent).toBe('UserRow 원본');
    expect(screen.queryByTestId('layers-empty')).toBeNull();
    expect(rowIds()).toEqual(['row']);
  });
});
