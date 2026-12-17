import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import type { Breakpoint, CanvasDocument, CanvasNode, Op } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, text } from '../store/testDocument';
import { InspectorPanel } from './InspectorPanel';
import { CSS_TEXT_ERROR, NUMBER_ERROR } from './parse';

const WIDGET: PaletteEntry = {
  pack: '@test/pack',
  name: 'Widget',
  category: 'test',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: true,
  props: {
    label: { type: 'text', label: '글자', default: '버튼' },
    body: { type: 'text', multiline: true },
    variant: { type: 'enum', options: ['primary', 'ghost'], default: 'primary' },
    disabled: { type: 'boolean', default: false },
    count: { type: 'number', min: 0, max: 10, step: 1 },
    onClick: { type: 'event', signature: '() => void' },
    items: { type: 'data', shape: 'array' },
    content: { type: 'slot' },
  },
};

const widget = (extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id: 'w',
  kind: 'instance',
  component: { source: 'pack', pack: '@test/pack', name: 'Widget' },
  props: { label: 'Save' },
  layout: { mode: 'none' },
  style: { width: 120 },
  responsive: { tablet: { height: 40 } },
  children: [],
  ...extra,
});

function makeDoc(extraNodes: CanvasNode[] = [], tokens: CanvasDocument['tokens'] = TOKENS) {
  const nodes: Record<string, CanvasNode> = {
    root: frame('root', { children: ['w', 'f', 't', 'free', ...extraNodes.map((n) => n.id)] }),
    w: widget(),
    f: frame('f'),
    t: text('t', 'Hello'),
    free: frame('free', { layout: { mode: 'free' }, children: ['p'] }),
    p: frame('p', { style: { x: 10, y: 20 } }),
  };
  for (const node of extraNodes) nodes[node.id] = node;
  return {
    schemaVersion: 1 as const,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes,
    components: {},
    tokens,
  };
}

const TOKENS: CanvasDocument['tokens'] = {
  'color.primary': { type: 'color', value: '#2357d9' },
  'space.4': { type: 'number', value: 16, unit: 'px' },
  'font.body': { type: 'string', value: 'system-ui' },
};

interface SetupOptions {
  doc?: CanvasDocument;
  select?: string[];
  palette?: PaletteEntry[] | null;
  breakpoint?: Breakpoint;
  allowed?: boolean;
}

function setup({
  doc = makeDoc(),
  select = ['w'],
  palette = [WIDGET],
  breakpoint = 'desktop',
  allowed = true,
}: SetupOptions = {}) {
  const store = createEditorStore({ doc });
  const realDispatch = store.getState().dispatch;
  const dispatch = vi.fn(realDispatch);
  store.setState({ dispatch, breakpoint });
  canvasStore.setState({ palette });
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
const fieldKeys = () =>
  screen.queryAllByTestId('inspector-field').map((element) => element.dataset['field']);
const textbox = (key: string) => within(fieldEl(key)).getByRole('textbox') as HTMLInputElement;
const ops = (dispatch: ReturnType<typeof vi.fn>): Op[] =>
  dispatch.mock.calls.map((call) => call[0] as Op);

async function typeInto(user: ReturnType<typeof userEvent.setup>, key: string, value: string) {
  const input = textbox(key);
  await user.clear(input);
  await user.type(input, value);
  return input;
}

describe('InspectorPanel states', () => {
  it('shows the empty state with nothing selected', () => {
    setup({ select: [] });
    expect(screen.getByTestId('inspector-empty')).toBeTruthy();
    expect(fieldKeys()).toEqual([]);
  });

  it('shows "N개 선택됨" and no fields for several selected nodes', () => {
    setup({ select: ['w', 'f'] });
    expect(screen.getByTestId('inspector-multi').textContent).toContain('2개 선택됨');
    expect(fieldKeys()).toEqual([]);
    expect(screen.queryByTestId('inspector-empty')).toBeNull();
  });

  it('shows the primary node label and kind in the head', () => {
    setup();
    expect(screen.getByTestId('inspector-node-label').textContent).toBe('Widget');
    expect(screen.getByText('컴포넌트 · @test/pack/Widget')).toBeTruthy();
  });

  it('shows only layout and style for a frame (no props)', () => {
    setup({ select: ['f'] });
    expect(screen.queryByRole('heading', { name: '컴포넌트' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '텍스트' })).toBeNull();
    expect(screen.getByRole('heading', { name: '레이아웃' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '스타일' })).toBeTruthy();
    expect(fieldKeys().every((key) => /^(layout|style)\./.test(key ?? ''))).toBe(true);
  });

  it('says the component info is loading while the palette is null, keeping style', () => {
    setup({ palette: null });
    expect(screen.getByTestId('inspector-props-loading').textContent).toBe(
      '컴포넌트 정보를 불러오는 중',
    );
    expect(fieldKeys().some((key) => key?.startsWith('props.'))).toBe(false);
    expect(fieldEl('style.width')).toBeTruthy();
  });

  it('names an unknown component and keeps style', () => {
    setup({ palette: [] });
    expect(screen.getByTestId('inspector-props-unknown').textContent).toBe(
      '알 수 없는 컴포넌트 @test/pack/Widget',
    );
    expect(fieldEl('style.width')).toBeTruthy();
  });

  it('shows the text section for a text node and no layout section (layout none)', () => {
    setup({ select: ['t'] });
    expect(screen.getByRole('heading', { name: '텍스트' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '레이아웃' })).toBeNull();
  });

  it('puts x and y first in the style section under a free parent', () => {
    setup({ select: ['p'] });
    const style = fieldKeys().filter((key) => key?.startsWith('style.'));
    expect(style.slice(0, 3)).toEqual(['style.x', 'style.y', 'style.width']);
    expect(textbox('style.x').value).toBe('10');
  });

  it('has no x and y outside a free parent', () => {
    setup({ select: ['f'] });
    expect(fieldKeys()).not.toContain('style.x');
  });

  it('disables every control and button when editing is not allowed', () => {
    setup({ allowed: false });
    const controls = [
      ...screen.getAllByRole('textbox'),
      ...screen.getAllByRole('combobox'),
      ...screen.getAllByRole('checkbox'),
      ...screen.getAllByRole('button'),
    ] as HTMLInputElement[];
    expect(controls.length).toBeGreaterThan(10);
    expect(controls.filter((control) => !control.disabled)).toEqual([]);
  });
});

describe('component props', () => {
  it('shows the matching control for each PropSpec type', () => {
    setup();
    expect(textbox('props.label').tagName).toBe('INPUT');
    expect(textbox('props.label').value).toBe('Save');
    expect(textbox('props.body').tagName).toBe('TEXTAREA');
    expect(within(fieldEl('props.variant')).getByRole('combobox')).toBeTruthy();
    expect(within(fieldEl('props.disabled')).getByRole('checkbox')).toBeTruthy();
    expect(textbox('props.count').tagName).toBe('INPUT');
    expect(textbox('props.onClick').tagName).toBe('INPUT');
    expect(textbox('props.items').tagName).toBe('INPUT');
    expect(within(fieldEl('props.content')).queryByRole('textbox')).toBeNull();
    expect(fieldEl('props.content').textContent).toContain('캔버스에서 안에 넣으세요');
    expect(screen.getByLabelText('글자')).toBe(textbox('props.label'));
  });

  it('text: Enter makes one setProps and one undo step', async () => {
    const { store, dispatch, user } = setup();
    await typeInto(user, 'props.label', 'Go{Enter}');
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { label: 'Go' } }]);
    expect(store.getState().doc.nodes['w']?.props['label']).toBe('Go');
    expect(store.getState().undoStack).toHaveLength(1);
  });

  it('text: leaving the field confirms too', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'props.label', 'Blur');
    await user.tab();
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { label: 'Blur' } }]);
  });

  it('multiline text: Enter is a new line, ⌘Enter confirms', async () => {
    const { dispatch, user } = setup();
    const area = textbox('props.body');
    await user.type(area, 'a{Enter}b');
    expect(dispatch).not.toHaveBeenCalled();
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { body: 'a\nb' } }]);
  });

  it('enum: picking an option makes setProps', async () => {
    const { dispatch, user } = setup();
    const select = within(fieldEl('props.variant')).getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe('primary');
    await user.selectOptions(select, 'ghost');
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { variant: 'ghost' } }]);
  });

  it('boolean: a click dispatches right away', async () => {
    const { dispatch, user } = setup();
    await user.click(within(fieldEl('props.disabled')).getByRole('checkbox'));
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { disabled: true } }]);
  });

  it('number: a valid number makes setProps, an empty field removes the prop', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'props.count', '3{Enter}');
    await typeInto(user, 'props.count', '{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setProps', id: 'w', patch: { count: 3 } },
      { t: 'setProps', id: 'w', patch: { count: null } },
    ]);
  });

  it('event: a handler name makes setEvent, an empty field removes it', async () => {
    const { store, dispatch, user } = setup();
    await typeInto(user, 'props.onClick', 'onSave{Enter}');
    expect(store.getState().doc.nodes['w']?.events).toEqual({ onClick: 'onSave' });
    await typeInto(user, 'props.onClick', '{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setEvent', id: 'w', event: 'onClick', handler: 'onSave' },
      { t: 'setEvent', id: 'w', event: 'onClick', handler: null },
    ]);
  });

  it('data: a path binds the prop; the chip unbinds it', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'props.items', 'user.items{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setProps', id: 'w', patch: { items: { bind: 'user.items' } } },
    ]);
    expect(within(fieldEl('props.items')).getByTestId('inspector-chip').textContent).toBe(
      '데이터: user.items',
    );
    await user.click(within(fieldEl('props.items')).getByRole('button', { name: /연결 해제/ }));
    expect(ops(dispatch)[1]).toEqual({ t: 'setProps', id: 'w', patch: { items: null } });
    expect(textbox('props.items').value).toBe('');
  });

  it('a bound text prop shows a chip and 연결 해제 sets null', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ props: { label: { bind: 'user.name' } } });
    const { dispatch, user } = setup({ doc });
    expect(within(fieldEl('props.label')).getByTestId('inspector-chip').textContent).toBe(
      '데이터: user.name',
    );
    await user.click(within(fieldEl('props.label')).getByRole('button', { name: /연결 해제/ }));
    expect(ops(dispatch)).toEqual([{ t: 'setProps', id: 'w', patch: { label: null } }]);
  });
});

describe('validation', () => {
  it('refuses abc in a number field: aria-invalid, message, no dispatch', async () => {
    const { dispatch, user } = setup();
    const input = await typeInto(user, 'style.paddingTop', 'abc{Enter}');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const message = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(message?.textContent).toBe('숫자를 입력하세요');
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('refuses abc in a size field with the size message', async () => {
    const { dispatch, user } = setup();
    const input = await typeInto(user, 'style.width', 'abc{Enter}');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(within(fieldEl('style.width')).getByText(/fill, hug, 50%/)).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['props.count', '11', '0~10 사이 값'],
    ['props.count', '1.5', '1 단위 값'],
    ['style.opacity', '1.5', '0~1 사이 값'],
    ['style.background', 'red', '#rgb, #rrggbb, #rrggbbaa 형식의 색을 입력하세요'],
    ['style.color', '#12', '#rgb, #rrggbb, #rrggbbaa 형식의 색을 입력하세요'],
    ['props.onClick', 'class', '예약어는 이름으로 쓸 수 없습니다'],
    ['props.onClick', '1abc', '영문자로 시작하는 이름을 입력하세요 (영문자·숫자·_·$)'],
    ['props.items', 'user..name', 'user.name 같은 데이터 경로를 입력하세요'],
  ])('refuses %s = %j with %j', async (key, value, message) => {
    const { dispatch, user } = setup();
    const input = await typeInto(user, key, `${value}{Enter}`);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe(
      message,
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('refuses an empty grid columns field and an empty gap', async () => {
    const doc = makeDoc([
      frame('g', { layout: { mode: 'grid', columns: '1fr', rowGap: 0, columnGap: 0 } }),
    ]);
    const { dispatch, user } = setup({ doc, select: ['g'] });
    const columns = await typeInto(user, 'layout.columns', '{Enter}');
    expect(columns.getAttribute('aria-invalid')).toBe('true');
    const gap = await typeInto(user, 'layout.rowGap', '{Enter}');
    expect(gap.getAttribute('aria-invalid')).toBe('true');
    expect(within(fieldEl('layout.rowGap')).getByText('값을 입력하세요')).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('clears the error once a valid value is confirmed', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'style.paddingTop', 'abc{Enter}');
    const input = await typeInto(user, 'style.paddingTop', '8px{Enter}');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { paddingTop: 8 } }]);
  });
});

describe('confirming', () => {
  it('Escape puts the document value back and makes no op', async () => {
    const { dispatch, user } = setup();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    const input = await typeInto(user, 'props.label', 'Draft');
    onWindowKey.mockClear();
    await user.keyboard('{Escape}');
    window.removeEventListener('keydown', onWindowKey);
    expect(input.value).toBe('Save');
    expect(onWindowKey).not.toHaveBeenCalled();
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('Escape also clears an error', async () => {
    const { user } = setup();
    const input = await typeInto(user, 'style.paddingTop', 'abc{Enter}');
    await user.keyboard('{Escape}');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.value).toBe('');
  });

  it('confirming the same value makes no op, even when written as 120px', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'props.label', 'Save{Enter}');
    await typeInto(user, 'style.width', '120px{Enter}');
    expect(dispatch).not.toHaveBeenCalled();
    expect(textbox('style.width').value).toBe('120');
  });

  it('retyping the exact shown text makes no op, even for a default the node does not hold', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ props: {} });
    const { dispatch, user } = setup({ doc });
    expect(textbox('props.label').value).toBe('버튼');
    await typeInto(user, 'props.label', '버튼{Enter}');
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
    expect(textbox('props.label').getAttribute('aria-invalid')).toBeNull();
  });

  it('sends a value typed on desktop to desktop when the breakpoint switches before confirming', async () => {
    const { store, dispatch, user } = setup();
    await typeInto(user, 'style.height', '999');
    act(() => store.getState().setBreakpoint('tablet'));
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { height: 999 } }]);
    expect(textbox('style.height').value).toBe('40');
    await user.tab();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(store.getState().doc.nodes['w']?.style.height).toBe(999);
    expect(store.getState().doc.nodes['w']?.responsive?.tablet?.height).toBe(40);
  });

  it('drops a value that does not parse when the breakpoint switches', async () => {
    const { store, dispatch, user } = setup();
    await typeInto(user, 'style.height', 'abc');
    act(() => store.getState().setBreakpoint('tablet'));
    expect(textbox('style.height').value).toBe('40');
    expect(textbox('style.height').getAttribute('aria-invalid')).toBeNull();
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sends a value typed and not confirmed to the old node when the selection moves', async () => {
    const doc = makeDoc([frame('f2', { style: { width: 300 } })]);
    const { dispatch, user } = setup({ doc, select: ['f'] });
    await typeInto(user, 'style.width', '200');
    act(() => selectionStore.getState().select(['f2']));
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'f', patch: { width: 200 } }]);
    expect(textbox('style.width').value).toBe('300');
    await user.tab();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('drops a value typed before the project starts reloading, even when its node then goes away', async () => {
    const doc = makeDoc([frame('f2')]);
    const store = createEditorStore({ doc });
    const dispatch = vi.fn(store.getState().dispatch);
    store.setState({ dispatch });
    canvasStore.setState({ palette: [WIDGET] });
    selectionStore.getState().select(['f']);
    const tree = (allowed: boolean) => (
      <EditorStoreProvider store={store}>
        <EditingAllowedContext value={allowed}>
          <InspectorPanel />
        </EditingAllowedContext>
      </EditorStoreProvider>
    );
    const { rerender } = render(tree(true));
    const user = userEvent.setup();
    await typeInto(user, 'style.width', '200');
    rerender(tree(false));
    expect(textbox('style.width').value).toBe('');
    act(() => selectionStore.getState().select(['f2']));
    rerender(tree(true));
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('drops a value that does not parse when the selection moves', async () => {
    const doc = makeDoc([frame('f2')]);
    const { dispatch, user } = setup({ doc, select: ['f'] });
    await typeInto(user, 'style.width', 'abc');
    act(() => selectionStore.getState().select(['f2']));
    await user.tab();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('shows the previous value after undo', async () => {
    const { store, user } = setup();
    await typeInto(user, 'props.label', 'Go{Enter}');
    await user.tab();
    expect(textbox('props.label').value).toBe('Go');
    act(() => {
      store.getState().undo();
    });
    expect(textbox('props.label').value).toBe('Save');
  });

  it('shows the new node values when the selection moves', () => {
    const doc = makeDoc([frame('f2', { style: { width: 300 } })]);
    setup({ doc, select: ['f'] });
    expect(textbox('style.width').value).toBe('');
    act(() => selectionStore.getState().select(['f2']));
    expect(textbox('style.width').value).toBe('300');
  });
});

describe('style and breakpoints', () => {
  it('on tablet writes the tablet layer and marks the overridden field', async () => {
    const { store, dispatch, user } = setup({ breakpoint: 'tablet' });
    expect(fieldEl('style.width').dataset['overridden']).toBeUndefined();
    expect(fieldEl('style.height').dataset['overridden']).toBe('true');
    await typeInto(user, 'style.width', '200{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', bp: 'tablet', patch: { width: 200 } },
    ]);
    expect(store.getState().doc.nodes['w']?.style.width).toBe(120);
    expect(fieldEl('style.width').dataset['overridden']).toBe('true');

    await user.click(within(fieldEl('style.width')).getByRole('button', { name: /기본값으로/ }));
    expect(ops(dispatch)[1]).toEqual({
      t: 'setStyle',
      id: 'w',
      bp: 'tablet',
      patch: { width: null },
    });
    expect(textbox('style.width').value).toBe('120');
    expect(fieldEl('style.width').dataset['overridden']).toBeUndefined();
  });

  it('names the breakpoint beside a field its layer changes (Tablet에서 바꿈, Mobile에서 바꿈)', () => {
    setup({ breakpoint: 'tablet' });
    expect(within(fieldEl('style.height')).getByTestId('override-note').textContent).toBe(
      'Tablet에서 바꿈',
    );
    expect(within(fieldEl('style.width')).queryByTestId('override-note')).toBeNull();
  });

  it('shows Mobile에서 바꿈 only for the mobile layer on mobile', () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ responsive: { tablet: { height: 40 }, mobile: { width: 90 } } });
    setup({ doc, breakpoint: 'mobile' });
    expect(within(fieldEl('style.width')).getByTestId('override-note').textContent).toBe(
      'Mobile에서 바꿈',
    );
    // The tablet layer's height shows on mobile but is not this breakpoint's layer.
    expect(textbox('style.height').value).toBe('40');
    expect(within(fieldEl('style.height')).queryByTestId('override-note')).toBeNull();
  });

  it('on desktop has no overridden fields and edits the base style', async () => {
    const { dispatch, user } = setup();
    expect(fieldEl('style.height').dataset['overridden']).toBeUndefined();
    await typeInto(user, 'style.height', 'fill{Enter}');
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { height: 'fill' } }]);
  });

  it('a select style field sets the value and 기본 removes it', async () => {
    const { dispatch, user } = setup();
    const select = within(fieldEl('style.textAlign')).getByRole('combobox');
    await user.selectOptions(select, 'center');
    await user.selectOptions(select, '');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', patch: { textAlign: 'center' } },
      { t: 'setStyle', id: 'w', patch: { textAlign: null } },
    ]);
  });

  it('a bound style value shows a chip; 연결 해제 removes it', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { background: { bind: 'theme.bg' } } });
    const { dispatch, user } = setup({ doc });
    expect(within(fieldEl('style.background')).getByTestId('inspector-chip').textContent).toBe(
      '데이터: theme.bg',
    );
    await user.click(
      within(fieldEl('style.background')).getByRole('button', { name: /연결 해제/ }),
    );
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { background: null } }]);
  });
});

describe('tokens', () => {
  it('lists only color tokens for a color field; picking one sets { token }', async () => {
    const { dispatch, user } = setup();
    await user.click(screen.getByRole('button', { name: '배경색 토큰 고르기' }));
    const list = screen.getByRole('listbox', { name: '배경색 토큰' });
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['color.primary#2357d9']);
    await user.click(within(list).getByRole('option'));
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', patch: { background: { token: 'color.primary' } } },
    ]);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(within(fieldEl('style.background')).getByTestId('inspector-chip').textContent).toBe(
      'color.primary',
    );
  });

  it('토큰 해제 writes the token value as a fixed value', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { paddingTop: { token: 'space.4' } } });
    const { dispatch, user } = setup({ doc });
    await user.click(
      within(fieldEl('style.paddingTop')).getByRole('button', { name: /토큰 해제/ }),
    );
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { paddingTop: 16 } }]);
    expect(textbox('style.paddingTop').value).toBe('16');
  });

  it('lists only number tokens for a number field, choosable with the keyboard', async () => {
    const doc = makeDoc([frame('s')]);
    const { dispatch, user } = setup({ doc, select: ['s'] });
    await user.click(screen.getByRole('button', { name: '간격 토큰 고르기' }));
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['space.416px']);
    options[0]!.focus();
    await user.keyboard('{Enter}');
    expect(ops(dispatch)).toEqual([
      {
        t: 'setLayout',
        id: 's',
        layout: {
          mode: 'stack',
          direction: 'column',
          gap: { token: 'space.4' },
          align: 'stretch',
          justify: 'start',
          wrap: false,
        },
      },
    ]);
  });

  it('warns on a token the document does not have', () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { color: { token: 'color.gone' } } });
    setup({ doc });
    expect(within(fieldEl('style.color')).getByTestId('inspector-chip').textContent).toBe(
      'color.gone · 없는 토큰',
    );
  });

  it('says there is no token to use when none fits', async () => {
    const { user } = setup({ doc: makeDoc([], {}) });
    await user.click(screen.getByRole('button', { name: '글자색 토큰 고르기' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(within(fieldEl('style.color')).getByText('사용할 수 있는 토큰이 없습니다')).toBeTruthy();
  });
});

describe('layout', () => {
  it('switching the mode sets that mode defaults', async () => {
    const { dispatch, user } = setup({ select: ['f'] });
    await user.selectOptions(within(fieldEl('layout.mode')).getByRole('combobox'), 'grid');
    expect(ops(dispatch)).toEqual([
      {
        t: 'setLayout',
        id: 'f',
        layout: { mode: 'grid', columns: 'repeat(2, 1fr)', rowGap: 0, columnGap: 0 },
      },
    ]);
    expect(fieldKeys()).toContain('layout.columns');
  });

  it('offers none only for a node without children', () => {
    setup({ select: ['free'] });
    const options = within(within(fieldEl('layout.mode')).getByRole('combobox'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(options).toEqual(['stack', 'grid', 'free']);
  });

  it('stack fields edit the layout', async () => {
    const { dispatch, user } = setup({ select: ['f'] });
    await typeInto(user, 'layout.gap', '8{Enter}');
    await user.click(within(fieldEl('layout.wrap')).getByRole('checkbox'));
    expect(ops(dispatch).map((op) => (op.t === 'setLayout' ? op.layout : null))).toEqual([
      expect.objectContaining({ gap: 8, wrap: false }),
      expect.objectContaining({ gap: 8, wrap: true }),
    ]);
  });

  it('no longer says on tablet that layout applies to every screen size', () => {
    setup({ select: ['f'], breakpoint: 'tablet' });
    expect(screen.queryByTestId('inspector-layout-note')).toBeNull();
    expect(screen.queryByText('레이아웃은 모든 화면 크기에 함께 적용됩니다')).toBeNull();
  });
});

describe('state tabs', () => {
  const tabs = () =>
    within(screen.getByRole('tablist', { name: '스타일 상태' })).getAllByRole('tab');
  const tab = (name: string) => screen.getByRole('tab', { name });
  const hoverDoc = () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({
      style: { width: 120, background: '#ffffff', color: '#111111' },
      states: { hover: { background: '#eeeeee' } },
    });
    return doc;
  };

  it('shows five tabs with 기본 selected for one unlocked node, and no note', () => {
    setup();
    expect(tabs().map((el) => el.textContent)).toEqual([
      '기본',
      '마우스 올림',
      '누름',
      '포커스',
      '비활성',
    ]);
    expect(tab('기본').getAttribute('aria-selected')).toBe('true');
    expect(tab('기본').tabIndex).toBe(0);
    expect(tab('누름').tabIndex).toBe(-1);
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('기본').id);
    expect(screen.queryByTestId('state-tab-note')).toBeNull();
    expect(screen.queryByTestId('state-tabs-blocked')).toBeNull();
  });

  it('has no tabs for several selected nodes', () => {
    setup({ select: ['w', 'f'] });
    expect(screen.getByTestId('inspector-multi')).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: '스타일 상태' })).toBeNull();
  });

  it('has no tabs for a locked node, which goes back to its base style', () => {
    const doc = makeDoc();
    doc.nodes['root'] = { ...doc.nodes['root']!, meta: { locked: true } };
    const { store } = setup({ doc });
    expect(screen.queryAllByRole('tablist', { name: '스타일 상태' })).toEqual([]);
    expect(screen.getByRole('heading', { name: '스타일' })).toBeTruthy();
    act(() => {
      store.getState().setInteractionState('hover');
    });
    expect(store.getState().interactionState).toBeNull();
  });

  it('a click or the arrow keys pick a state; the tab follows the store', async () => {
    const { store, user } = setup();
    await user.click(tab('마우스 올림'));
    expect(store.getState().interactionState).toBe('hover');
    expect(tab('마우스 올림').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowRight}');
    expect(store.getState().interactionState).toBe('active');
    expect(document.activeElement).toBe(tab('누름'));
    await user.keyboard('{End}');
    expect(store.getState().interactionState).toBe('disabled');
    await user.keyboard('{ArrowRight}');
    expect(store.getState().interactionState).toBeNull();
    expect(document.activeElement).toBe(tab('기본'));
    act(() => {
      store.getState().setInteractionState('focus');
    });
    expect(tab('포커스').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('포커스').id);
  });

  it('on tablet every tab is aria-disabled with the reason, and nothing changes the state', async () => {
    const { store, user } = setup({ breakpoint: 'tablet' });
    const reason = screen.getByTestId('state-tabs-blocked');
    expect(reason.textContent).toBe('상태 스타일은 Desktop에서 고칩니다');
    for (const el of tabs()) {
      expect(el.getAttribute('aria-disabled')).toBe('true');
      expect(el.getAttribute('aria-describedby')).toBe(reason.id);
    }
    await user.click(tab('마우스 올림'));
    tab('기본').focus();
    await user.keyboard('{ArrowRight}');
    expect(store.getState().interactionState).toBeNull();
    expect(tab('기본').getAttribute('aria-selected')).toBe('true');
  });

  it('a state tab shows the base style with the state layer on top, marking what the state sets', () => {
    const { store } = setup({ doc: hoverDoc() });
    act(() => {
      store.getState().setInteractionState('hover');
    });
    expect(textbox('style.background').value).toBe('#eeeeee');
    expect(textbox('style.color').value).toBe('#111111');
    expect(fieldEl('style.background').dataset['overridden']).toBe('true');
    expect(within(fieldEl('style.background')).getByTestId('override-note').textContent).toBe(
      '덮어씀',
    );
    expect(fieldEl('style.color').dataset['overridden']).toBeUndefined();
    expect(within(fieldEl('style.color')).queryByTestId('override-note')).toBeNull();
    expect(screen.getByTestId('state-tab-note').textContent).toBe(
      '상태 탭은 스타일에만 적용됩니다',
    );
  });

  it('edits the state layer with setStyle { state }, and undo takes it back', async () => {
    const { store, dispatch, user } = setup({ doc: hoverDoc() });
    act(() => {
      store.getState().setInteractionState('active');
    });
    await typeInto(user, 'style.background', '#ff0000{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', state: 'active', patch: { background: '#ff0000' } },
    ]);
    expect(store.getState().doc.nodes['w']?.states?.active).toEqual({ background: '#ff0000' });
    expect(store.getState().doc.nodes['w']?.style.background).toBe('#ffffff');
    expect(within(fieldEl('style.background')).getByTestId('override-note')).toBeTruthy();

    act(() => {
      store.getState().undo();
    });
    expect(store.getState().doc.nodes['w']?.states?.active).toBeUndefined();
    expect(textbox('style.background').value).toBe('#ffffff');
    expect(fieldEl('style.background').dataset['overridden']).toBeUndefined();
  });

  it('shows a base-style data binding read-only on a state tab, removable on 기본', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { background: { bind: 'theme.bg' } } });
    const { store, dispatch, user } = setup({ doc });
    act(() => {
      store.getState().setInteractionState('hover');
    });
    const background = fieldEl('style.background');
    expect(within(background).getByTestId('inspector-chip').textContent).toBe('데이터: theme.bg');
    expect(within(background).queryByRole('button', { name: /연결 해제/ })).toBeNull();
    // Other fields still write the state layer.
    await typeInto(user, 'style.color', '#00ff00{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', state: 'hover', patch: { color: '#00ff00' } },
    ]);
    act(() => {
      store.getState().setInteractionState(null);
    });
    expect(
      within(fieldEl('style.background')).getByRole('button', { name: /연결 해제/ }),
    ).toBeTruthy();
  });

  it('기본값으로 removes the key from the state layer only', async () => {
    const { store, dispatch, user } = setup({ doc: hoverDoc() });
    act(() => {
      store.getState().setInteractionState('hover');
    });
    await user.click(
      within(fieldEl('style.background')).getByRole('button', { name: /기본값으로/ }),
    );
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', state: 'hover', patch: { background: null } },
    ]);
    expect(textbox('style.background').value).toBe('#ffffff');
    expect(store.getState().doc.nodes['w']?.style.background).toBe('#ffffff');
  });

  it('keeps editing the base for layout and props, and for style on the 기본 tab', async () => {
    const { store, dispatch, user } = setup({ doc: hoverDoc() });
    act(() => {
      store.getState().setInteractionState('hover');
    });
    await typeInto(user, 'props.label', 'Go{Enter}');
    act(() => {
      store.getState().setInteractionState(null);
    });
    await typeInto(user, 'style.background', '#000000{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setProps', id: 'w', patch: { label: 'Go' } },
      { t: 'setStyle', id: 'w', patch: { background: '#000000' } },
    ]);
    expect(screen.queryByTestId('state-tab-note')).toBeNull();
  });
});

describe('font, shadow and letter spacing (T3.4)', () => {
  it('shows 그림자 after 불투명도, and 글꼴 and 자간 with the other font fields', () => {
    setup();
    const keys = fieldKeys();
    expect(keys.indexOf('style.shadow')).toBe(keys.indexOf('style.opacity') + 1);
    expect(keys.indexOf('style.fontFamily')).toBe(keys.indexOf('style.fontSize') - 1);
    expect(keys.indexOf('style.letterSpacing')).toBe(keys.indexOf('style.lineHeight') + 1);
  });

  it('writes a typed font stack, shadow and negative letter spacing', async () => {
    const { dispatch, user } = setup();
    await typeInto(user, 'style.fontFamily', 'Inter, sans-serif{Enter}');
    await typeInto(user, 'style.shadow', '0 1px 2px #0003{Enter}');
    await typeInto(user, 'style.letterSpacing', '-0.5{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', patch: { fontFamily: 'Inter, sans-serif' } },
      { t: 'setStyle', id: 'w', patch: { shadow: '0 1px 2px #0003' } },
      { t: 'setStyle', id: 'w', patch: { letterSpacing: -0.5 } },
    ]);
  });

  it('refuses CSS that would end the declaration, keeping the typed text and sending nothing', async () => {
    const { dispatch, user } = setup();
    const input = await typeInto(user, 'style.shadow', 'red; color: blue{Enter}');
    expect(within(fieldEl('style.shadow')).getByText(CSS_TEXT_ERROR)).toBeTruthy();
    expect(input.value).toBe('red; color: blue');
    await typeInto(user, 'style.letterSpacing', 'wide{Enter}');
    expect(within(fieldEl('style.letterSpacing')).getByText(NUMBER_ERROR)).toBeTruthy();
    expect(ops(dispatch)).toEqual([]);
  });

  it('removes the value when the field is emptied', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { fontFamily: 'Georgia' } });
    const { dispatch, user } = setup({ doc });
    await typeInto(user, 'style.fontFamily', '{Enter}');
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { fontFamily: null } }]);
  });

  it('lists only string tokens for 글꼴 and 그림자, and number tokens for 자간', async () => {
    const doc = makeDoc([], {
      ...TOKENS,
      'shadow.sm': { type: 'string', value: '0 1px 2px #0003' },
    });
    const { dispatch, user } = setup({ doc });
    const optionsOf = async (label: string) => {
      await user.click(screen.getByRole('button', { name: `${label} 토큰 고르기` }));
      const list = screen.getByRole('listbox', { name: `${label} 토큰` });
      return within(list)
        .getAllByRole('option')
        .map((option) => option.firstChild?.textContent);
    };
    expect(await optionsOf('글꼴')).toEqual(['font.body', 'shadow.sm']);
    await user.click(screen.getByRole('option', { name: /font\.body/ }));
    expect(await optionsOf('그림자')).toEqual(['font.body', 'shadow.sm']);
    await user.click(screen.getByRole('option', { name: /shadow\.sm/ }));
    expect(await optionsOf('자간')).toEqual(['space.4']);
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', patch: { fontFamily: { token: 'font.body' } } },
      { t: 'setStyle', id: 'w', patch: { shadow: { token: 'shadow.sm' } } },
    ]);
  });

  describe('number token units', () => {
    const UNIT_TOKENS: CanvasDocument['tokens'] = {
      ...TOKENS,
      'line.tight': { type: 'number', value: 1.2, unit: 'none' },
      'weight.bold': { type: 'number', value: 700, unit: 'none' },
    };
    const optionsOf = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
      await user.click(screen.getByRole('button', { name: `${label} 토큰 고르기` }));
      const list = screen.getByRole('listbox', { name: `${label} 토큰` });
      const names = within(list)
        .getAllByRole('option')
        .map((option) => option.firstChild?.textContent);
      await user.click(screen.getByRole('button', { name: `${label} 토큰 고르기` }));
      return names;
    };

    it('lists only px tokens for length fields and only unitless tokens for 줄 높이 and 글자 굵기', async () => {
      const { user } = setup({ doc: makeDoc([], UNIT_TOKENS) });
      expect(await optionsOf(user, '자간')).toEqual(['space.4']);
      expect(await optionsOf(user, '글자 크기')).toEqual(['space.4']);
      expect(await optionsOf(user, '안쪽 여백 위')).toEqual(['space.4']);
      expect(await optionsOf(user, '모서리 둥글기')).toEqual(['space.4']);
      expect(await optionsOf(user, '줄 높이')).toEqual(['line.tight', 'weight.bold']);
      expect(await optionsOf(user, '글자 굵기')).toEqual(['line.tight', 'weight.bold']);
    });

    it('lists only px tokens for the stack gap', async () => {
      const doc = makeDoc([frame('s')], UNIT_TOKENS);
      const { user } = setup({ doc, select: ['s'] });
      expect(await optionsOf(user, '간격')).toEqual(['space.4']);
    });

    it('says there is no token to use when only the other unit exists', async () => {
      const { user } = setup({
        doc: makeDoc([], { 'space.4': { type: 'number', value: 16, unit: 'px' } }),
      });
      await user.click(screen.getByRole('button', { name: '줄 높이 토큰 고르기' }));
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(
        within(fieldEl('style.lineHeight')).getByText('사용할 수 있는 토큰이 없습니다'),
      ).toBeTruthy();
    });

    it('warns on a token of the wrong unit and leaves the value as it is', () => {
      const doc = makeDoc([], UNIT_TOKENS);
      doc.nodes['w'] = widget({
        style: {
          lineHeight: { token: 'space.4' },
          letterSpacing: { token: 'line.tight' },
          fontSize: { token: 'space.4' },
          color: { token: 'space.4' },
        },
      });
      const { dispatch, store } = setup({ doc });
      const chip = (key: string) => within(fieldEl(key)).getByTestId('inspector-chip').textContent;
      expect(chip('style.lineHeight')).toBe('space.4 · 단위가 맞지 않는 토큰');
      expect(chip('style.letterSpacing')).toBe('line.tight · 단위가 맞지 않는 토큰');
      expect(chip('style.fontSize')).toBe('space.4');
      expect(chip('style.color')).toBe('space.4 · 종류가 맞지 않는 토큰');
      expect(ops(dispatch)).toEqual([]);
      expect(store.getState().doc.nodes['w']?.style.lineHeight).toEqual({ token: 'space.4' });
    });

    it('토큰 해제 on a token of the wrong unit removes the value instead of writing it in the wrong unit', async () => {
      const doc = makeDoc([], UNIT_TOKENS);
      doc.nodes['w'] = widget({ style: { lineHeight: { token: 'space.4' } } });
      const { dispatch, user } = setup({ doc });
      await user.click(
        within(fieldEl('style.lineHeight')).getByRole('button', { name: /토큰 해제/ }),
      );
      expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { lineHeight: null } }]);
    });
  });

  it('토큰 해제 on a string token writes its text', async () => {
    const doc = makeDoc();
    doc.nodes['w'] = widget({ style: { fontFamily: { token: 'font.body' } } });
    const { dispatch, user } = setup({ doc });
    await user.click(
      within(fieldEl('style.fontFamily')).getByRole('button', { name: /토큰 해제/ }),
    );
    expect(ops(dispatch)).toEqual([{ t: 'setStyle', id: 'w', patch: { fontFamily: 'system-ui' } }]);
  });

  it('writes into the state tab and the breakpoint like the other fields', async () => {
    const { store, dispatch, user } = setup();
    act(() => {
      store.getState().setInteractionState('hover');
    });
    await typeInto(user, 'style.shadow', 'none{Enter}');
    act(() => {
      store.getState().setInteractionState(null);
      store.getState().setBreakpoint('tablet');
    });
    await typeInto(user, 'style.letterSpacing', '2{Enter}');
    expect(ops(dispatch)).toEqual([
      { t: 'setStyle', id: 'w', state: 'hover', patch: { shadow: 'none' } },
      { t: 'setStyle', id: 'w', bp: 'tablet', patch: { letterSpacing: 2 } },
    ]);
    expect(fieldEl('style.letterSpacing').dataset['overridden']).toBe('true');
  });
});

describe('text node', () => {
  it('⌘Enter in the text field makes setText', async () => {
    const { dispatch, user } = setup({ select: ['t'] });
    await typeInto(user, 'text', 'Bye');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(ops(dispatch)).toEqual([{ t: 'setText', id: 't', text: 'Bye' }]);
  });
});
