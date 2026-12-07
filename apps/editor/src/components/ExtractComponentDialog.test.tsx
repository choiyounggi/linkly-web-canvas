import { OpError, planExtractComponent, type CanvasDocument } from '@linkly/ir';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore } from '../canvas/canvasStore';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, text } from '../store/testDocument';
import { installKeymap } from '../shell/keymap';
import { createExtractDialogStore, extractDialogStore } from './componentActions';
import { ExtractComponentDialog } from './ExtractComponentDialog';

vi.mock('@linkly/ir', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@linkly/ir')>();
  return { ...actual, planExtractComponent: vi.fn(actual.planExtractComponent) };
});

/** root ─ s ─ (a "Title", b "Body", c "Note");  root ─ other ─ d "D" (also component Title's root) */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['s', 'other'] }),
      s: frame('s', { children: ['a', 'b', 'c'] }),
      a: text('a', 'Title'),
      b: text('b', 'Body'),
      c: text('c', 'Note'),
      other: frame('other', { children: ['d'] }),
      d: text('d', 'D'),
      cr: text('cr', 'old'),
    },
    components: { c_old: { id: 'c_old', name: 'Title', root: 'cr', props: [] } },
    tokens: {},
  };
}

function setup({ ids = ['a', 'b', 'c'], allowed = true, doc = makeDoc() } = {}) {
  const editor = createEditorStore({ doc });
  const dispatch = vi.fn(editor.getState().dispatch);
  editor.setState({ dispatch });
  const dialog = createExtractDialogStore();
  canvasStore.setState({ palette: [] });
  selectionStore.getState().select(ids);
  const opener = document.createElement('button');
  opener.textContent = 'opener';
  document.body.append(opener);
  opener.focus();
  const tree = (editingAllowed: boolean) => (
    <EditingAllowedContext value={editingAllowed}>
      <EditorStoreProvider store={editor}>
        <ExtractComponentDialog store={dialog} />
      </EditorStoreProvider>
    </EditingAllowedContext>
  );
  const { rerender, unmount } = render(tree(allowed));
  act(() => dialog.getState().open(ids));
  return {
    editor,
    dispatch,
    dialog,
    opener,
    setAllowed: (editingAllowed: boolean) => rerender(tree(editingAllowed)),
    unmount,
    before: structuredClone(doc),
    user: userEvent.setup(),
  };
}

const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: '이름' });
const createButton = () => screen.getByRole<HTMLButtonElement>('button', { name: '만들기' });
const propField = (label: string) =>
  screen.getByRole<HTMLInputElement>('textbox', { name: `${label} 속성 이름` });

afterEach(() => {
  selectionStore.getState().clear();
  document.body.replaceChildren();
  vi.mocked(planExtractComponent).mockClear();
});

describe('ExtractComponentDialog', () => {
  it('renders nothing until the store has a request', () => {
    const dialog = createExtractDialogStore();
    render(
      <EditorStoreProvider store={createEditorStore({ doc: makeDoc() })}>
        <ExtractComponentDialog store={dialog} />
      </EditorStoreProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens as a modal dialog with a default name, focused, and every value unchecked', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: '컴포넌트로 만들기' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(nameField().value).toBe('Component');
    expect(document.activeElement).toBe(nameField());
    const boxes = within(dialog).getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((box) => box.checked)).toEqual([false, false, false]);
    expect(within(dialog).getByRole('checkbox', { name: 'Title · 글자' })).toBeTruthy();
    expect(propField('Title · 글자').value).toBe('titleText');
    // Each row shows its value now, outside the checkbox's name.
    const rows = within(dialog).getAllByTestId('extract-candidate');
    expect(rows.map((row) => within(row).getByText(/^(Title|Body|Note)$/).textContent)).toEqual([
      'Title',
      'Body',
      'Note',
    ]);
  });

  it('makes the component with one dispatch of an op array, selects the instance and closes', async () => {
    const { editor, dispatch, dialog, user } = setup();
    await user.clear(nameField());
    await user.type(nameField(), 'UserRow');
    await user.click(screen.getByRole('checkbox', { name: 'Title · 글자' }));
    await user.click(createButton());

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(Array.isArray(dispatch.mock.calls[0]![0])).toBe(true);
    const { doc } = editor.getState();
    const component = Object.values(doc.components).find((c) => c.name === 'UserRow')!;
    expect(component.props).toEqual([
      { name: 'titleText', target: { node: expect.any(String), field: 'text' } },
    ]);
    const instance = doc.nodes.s!.children[0]!;
    expect(doc.nodes.s!.children).toHaveLength(1);
    expect(doc.nodes[instance]).toMatchObject({ kind: 'instance' });
    expect(selectionStore.getState().selected).toEqual([instance]);
    expect(dialog.getState().request).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('sends nothing on 취소 or Escape and gives focus back to the opener', async () => {
    const { dispatch, opener, dialog, user, editor, before } = setup();
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);

    act(() => dialog.getState().open(['a']));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.getState().doc).toStrictEqual(before);
  });

  it('refuses a name that is not PascalCase or already used, and keeps 만들기 off', async () => {
    const { user, dispatch } = setup();
    await user.clear(nameField());
    await user.type(nameField(), 'user row');
    expect(screen.getByText('영문 대문자로 시작하고 영문·숫자만 쓰세요')).toBeTruthy();
    expect(nameField().getAttribute('aria-invalid')).toBe('true');
    expect(createButton().disabled).toBe(true);
    await user.clear(nameField());
    await user.type(nameField(), 'Title{Enter}');
    expect(screen.getByText('같은 이름의 컴포넌트가 있습니다')).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('checks the names of checked values only: empty, not an identifier, repeated', async () => {
    const { user } = setup();
    expect(propField('Title · 글자').disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'Title · 글자' }));
    await user.click(screen.getByRole('checkbox', { name: 'Body · 글자' }));
    await user.clear(propField('Title · 글자'));
    expect(screen.getByText('값을 입력하세요')).toBeTruthy();
    await user.type(propField('Title · 글자'), '1x');
    expect(screen.getByText(/영문자로 시작하는 이름/)).toBeTruthy();
    await user.clear(propField('Title · 글자'));
    await user.type(propField('Title · 글자'), 'bodyText');
    expect(screen.getAllByText('같은 이름이 이미 있습니다')).toHaveLength(2);
    expect(createButton().disabled).toBe(true);
  });

  it('shows why nodes under different parents cannot be grouped, and changes nothing', async () => {
    const { user, dispatch, editor, before } = setup({ ids: ['a', 'd'] });
    await user.click(createButton());
    expect(screen.getByRole('alert').textContent).toContain(
      '같은 부모 안에 나란히 있는 노드만 묶을 수 있습니다',
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.getState().doc).toStrictEqual(before);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows the cycle sentence, and the fallback with the raw message for other errors', async () => {
    const { user, dispatch } = setup({ ids: ['a'] });
    // The UI cannot build a cycle yet (no component editing): the plan is made to throw one.
    vi.mocked(planExtractComponent).mockImplementationOnce(() => {
      throw new OpError('COMPONENT_CYCLE', 'component cycle: c1 → c1');
    });
    await user.clear(nameField());
    await user.type(nameField(), 'Loop');
    await user.click(createButton());
    expect(screen.getByRole('alert').textContent).toBe('컴포넌트가 자기 자신을 포함하게 됩니다');

    vi.mocked(planExtractComponent).mockImplementationOnce(() => {
      throw new OpError('INVALID_OP', 'odd');
    });
    await user.click(createButton());
    const alert = screen.getByRole('alert').textContent;
    expect(alert).toContain('컴포넌트를 만들지 못했습니다');
    expect(alert).toContain('INVALID_OP: odd');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('extracts a single node, defaulting the name from its label', async () => {
    const { user, editor } = setup({ ids: ['b'] });
    expect(nameField().value).toBe('Body');
    await user.click(createButton());
    const { doc } = editor.getState();
    expect(Object.values(doc.components).map((c) => c.name)).toContain('Body');
    expect(doc.nodes.b).toBeUndefined();
  });

  it('numbers a default name that is taken and says when there is nothing to expose', () => {
    const doc = makeDoc();
    doc.nodes.s = frame('s', { children: ['a', 'b', 'c', 'empty'] });
    doc.nodes.empty = frame('empty', { meta: { name: 'Title' } });
    setup({ ids: ['empty'], doc });
    expect(nameField().value).toBe('Title2');
    expect(screen.getByTestId('extract-no-candidates').textContent).toBe(
      '바꿀 수 있는 값이 없습니다',
    );
  });

  it('closes when editing turns off, and does not open while it is off', () => {
    const { dialog, setAllowed, dispatch } = setup({ ids: ['a'] });
    expect(screen.getByRole('dialog')).toBeTruthy();
    act(() => setAllowed(false));
    expect(dialog.getState().request).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => dialog.getState().open(['a']));
    expect(dialog.getState().request).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps its form and ids when asked to open again while open', async () => {
    const { dialog, user } = setup({ ids: ['a', 'b'] });
    const request = dialog.getState().request;
    await user.clear(nameField());
    await user.type(nameField(), 'Card');
    await user.click(screen.getByRole('checkbox', { name: 'Title · 글자' }));
    act(() => dialog.getState().open(['d']));
    expect(dialog.getState().request).toBe(request);
    expect(nameField().value).toBe('Card');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Title · 글자' }).checked).toBe(
      true,
    );
    expect(screen.getAllByTestId('extract-candidate')).toHaveLength(2);
  });

  it('keeps focus in the dialog on a click outside its fields, and lets a label click through', async () => {
    const { user } = setup({ ids: ['a'] });
    const dialog = screen.getByRole('dialog');
    expect(fireEvent.mouseDown(screen.getByRole('heading'))).toBe(false);
    expect(fireEvent.mouseDown(screen.getByTestId('extract-dialog-backdrop'))).toBe(false);
    expect(fireEvent.mouseDown(nameField())).toBe(true);
    expect(document.activeElement).toBe(nameField());
    await user.click(screen.getByText('밖에서 바꿀 수 있는 값'));
    // The control that had focus keeps it (not the page, not the box).
    expect(document.activeElement).toBe(nameField());
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.click(screen.getByText('Title · 글자'));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Title · 글자' }).checked).toBe(
      true,
    );
  });

  it('cycles Tab inside', async () => {
    const { user } = setup({ ids: ['a'] });
    // Focus order: name, checkbox, 취소, 만들기 (the unchecked name field is disabled).
    createButton().focus();
    await user.tab();
    expect(document.activeElement).toBe(nameField());
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(createButton());
  });

  it('sends Tab from the box itself to the first control and Shift+Tab to the last', async () => {
    const { user } = setup({ ids: ['a'] });
    const dialog = screen.getByRole('dialog');
    await user.click(screen.getByRole('heading', { name: '컴포넌트로 만들기' }));
    // Focus taken off a control lands on the box (the dialog's blur guard).
    act(() => nameField().blur());
    expect(document.activeElement).toBe(dialog);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(createButton());
    act(() => dialog.focus());
    await user.tab();
    expect(document.activeElement).toBe(nameField());
  });

  it('leaves Escape to 한글 composition, then closes on a plain Escape', async () => {
    const { user, dialog } = setup({ ids: ['a'] });
    await user.clear(nameField());
    await user.type(nameField(), 'Card');
    fireEvent.keyDown(nameField(), { key: 'Escape', isComposing: true });
    fireEvent.keyDown(nameField(), { key: 'Escape', keyCode: 229 });
    expect(dialog.getState().request).not.toBeNull();
    expect(nameField().value).toBe('Card');
    fireEvent.keyDown(nameField(), { key: 'Escape' });
    expect(dialog.getState().request).toBeNull();
  });

  it('clears its store when unmounted while open', () => {
    const { dialog, unmount } = setup({ ids: ['a'] });
    expect(dialog.getState().request).not.toBeNull();
    unmount();
    expect(dialog.getState().request).toBeNull();
  });
});

describe('the window keymap while the dialog is open', () => {
  it('ignores ⌘Z sent with focus on the page, by the open request alone', () => {
    const undo = vi.fn();
    const uninstall = installKeymap(window, () => ({ undo }));
    render(
      <EditorStoreProvider store={createEditorStore({ doc: makeDoc() })}>
        <ExtractComponentDialog />
      </EditorStoreProvider>,
    );
    try {
      act(() => extractDialogStore.getState().open(['a']));
      expect(screen.getByRole('dialog')).toBeTruthy();
      // Not through the dialog's own key handler: straight from the page body to window.
      expect(fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true })).toBe(
        true,
      );
      expect(undo).not.toHaveBeenCalled();
      act(() => extractDialogStore.getState().close());
      fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true });
      expect(undo).toHaveBeenCalledTimes(1);
    } finally {
      uninstall();
      act(() => extractDialogStore.getState().close());
    }
  });
});
