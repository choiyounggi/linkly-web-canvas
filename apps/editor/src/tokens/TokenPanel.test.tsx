import { OpError, tokenUsageCounts, type CanvasDocument, type Op } from '@linkly/ir';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { componentDocument } from '../canvas/componentTestDocument';
import { TOKEN_NAME_ERROR } from '../components/componentModel';
import { COLOR_ERROR } from '../inspector/parse';
import { selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame } from '../store/testDocument';
import { GO_TO_FAILED, TokenPanel } from './TokenPanel';

// The real tokenUsageCounts, watched: the panel must not count while its tab is hidden.
vi.mock('@linkly/ir', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@linkly/ir')>();
  return { ...actual, tokenUsageCounts: vi.fn(actual.tokenUsageCounts) };
});
const countSpy = vi.mocked(tokenUsageCounts);

/**
 * componentDocument with tokens: color.brand on the page's label (style) and
 * inside UserRow's original (box), space.4 on nobody, font.body on nobody.
 */
function tokenDocument(): CanvasDocument {
  const doc = componentDocument();
  doc.tokens = {
    'color.brand': { type: 'color', value: '#2357d9' },
    'space.4': { type: 'number', value: 16, unit: 'px' },
    'font.body': { type: 'string', value: 'Inter' },
  };
  doc.nodes['label'] = { ...doc.nodes['label']!, style: { color: { token: 'color.brand' } } };
  doc.nodes['box'] = { ...doc.nodes['box']!, style: { background: { token: 'color.brand' } } };
  return doc;
}

function setup(doc: CanvasDocument = tokenDocument()) {
  const store = createEditorStore({ doc });
  const dispatch = vi.fn(store.getState().dispatch);
  store.setState({ dispatch });
  render(
    <EditorStoreProvider store={store}>
      <TokenPanel />
    </EditorStoreProvider>,
  );
  return { store, dispatch, user: userEvent.setup() };
}

afterEach(() => {
  act(() => selectionStore.getState().clear());
});

const ops = (dispatch: ReturnType<typeof vi.fn>): Op[] =>
  dispatch.mock.calls.map((call) => call[0] as Op);
const row = (name: string): HTMLElement => {
  const found = screen.queryAllByTestId('token-row').find((el) => el.dataset['token'] === name);
  if (found === undefined) throw new Error(`no row ${name}`);
  return found;
};
const openRow = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(row(name)).getByRole('button', { expanded: false }));
  return row(name);
};

describe('TokenPanel list', () => {
  it('shows each group with its tokens in name order, a swatch for colors and the use count', () => {
    const doc = tokenDocument();
    doc.tokens['color.accent'] = { type: 'color', value: '#d92357' };
    setup(doc);
    const groups = screen.getAllByTestId('token-group');
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['색', '간격', '글꼴']);
    expect(
      within(groups[0]!)
        .getAllByTestId('token-row')
        .map((el) => el.dataset['token']),
    ).toEqual(['color.accent', 'color.brand']);
    expect(within(row('color.brand')).getByTestId('token-usage-count').textContent).toBe('2곳');
    expect(within(row('space.4')).getByTestId('token-usage-count').textContent).toBe('0곳');
    expect(row('space.4').textContent).toContain('16px');
    expect(within(row('color.brand')).getByTestId('token-swatch')).toBeTruthy();
    expect(within(row('space.4')).queryByTestId('token-swatch')).toBeNull();
    expect(screen.queryByTestId('tokens-empty')).toBeNull();
  });

  it('says there are no tokens and offers 토큰 추가 when the document has none', async () => {
    const { user } = setup(componentDocument());
    const empty = screen.getByTestId('tokens-empty');
    expect(empty.textContent).toContain('토큰이 없습니다');
    await user.click(within(empty).getByRole('button', { name: '토큰 추가' }));
    expect(screen.getByRole('form', { name: '토큰 추가' })).toBeTruthy();
    expect(screen.queryByTestId('tokens-empty')).toBeNull();
  });
});

describe('TokenPanel add', () => {
  it('adds a token with one setToken; the name starts with the group prefix', async () => {
    const { dispatch, user } = setup(componentDocument());
    await user.click(screen.getAllByRole('button', { name: '토큰 추가' })[0]!);
    const form = screen.getByRole('form', { name: '토큰 추가' });
    const name = within(form).getByLabelText('이름') as HTMLInputElement;
    expect(name.value).toBe('color.');
    await user.type(name, 'brand');
    await user.type(within(form).getByLabelText('값'), '#2357d9');
    await user.click(within(form).getByRole('button', { name: '추가' }));
    expect(ops(dispatch)).toEqual([
      { t: 'setToken', name: 'color.brand', value: { type: 'color', value: '#2357d9' } },
    ]);
    expect(screen.queryByRole('form')).toBeNull();
    // The new token's row is open.
    expect(within(row('color.brand')).getByLabelText('이름')).toBeTruthy();
  });

  it('switches the prefix and kind with the group while nothing was typed after the prefix', async () => {
    const { dispatch, user } = setup(componentDocument());
    await user.click(screen.getAllByRole('button', { name: '토큰 추가' })[0]!);
    const form = screen.getByRole('form', { name: '토큰 추가' });
    await user.selectOptions(within(form).getByLabelText('묶음'), 'space');
    expect((within(form).getByLabelText('이름') as HTMLInputElement).value).toBe('space.');
    expect((within(form).getByLabelText('종류') as HTMLSelectElement).value).toBe('number-px');
    await user.type(within(form).getByLabelText('이름'), '4');
    await user.type(within(form).getByLabelText('값'), '16');
    await user.selectOptions(within(form).getByLabelText('묶음'), 'font');
    expect((within(form).getByLabelText('이름') as HTMLInputElement).value).toBe('space.4');
    // 글꼴 starts as a string; the kind is chosen back.
    expect((within(form).getByLabelText('종류') as HTMLSelectElement).value).toBe('string');
    await user.selectOptions(within(form).getByLabelText('종류'), 'number-px');
    await user.click(within(form).getByRole('button', { name: '추가' }));
    expect(ops(dispatch)).toEqual([
      { t: 'setToken', name: 'space.4', value: { type: 'number', value: 16, unit: 'px' } },
    ]);
  });

  it('shows why a name or value is refused under its field, keeps what was typed and sends nothing', async () => {
    const { dispatch, user } = setup(componentDocument());
    await user.click(screen.getAllByRole('button', { name: '토큰 추가' })[0]!);
    const form = screen.getByRole('form', { name: '토큰 추가' });
    const name = within(form).getByLabelText('이름') as HTMLInputElement;
    await user.clear(name);
    await user.type(name, 'Color..Brand');
    await user.type(within(form).getByLabelText('값'), 'blue');
    await user.click(within(form).getByRole('button', { name: '추가' }));
    const alerts = within(form).getAllByRole('alert');
    expect(alerts.map((alert) => alert.textContent)).toEqual([TOKEN_NAME_ERROR, COLOR_ERROR]);
    expect(name.value).toBe('Color..Brand');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect((within(form).getByLabelText('값') as HTMLInputElement).value).toBe('blue');
    expect(ops(dispatch)).toEqual([]);
  });

  it('refuses a name another token already becomes as a CSS variable', async () => {
    const { dispatch, user } = setup();
    await user.click(screen.getByRole('button', { name: '토큰 추가' }));
    const form = screen.getByRole('form', { name: '토큰 추가' });
    await user.clear(within(form).getByLabelText('이름'));
    await user.type(within(form).getByLabelText('이름'), 'color-brand');
    await user.type(within(form).getByLabelText('값'), '#000000');
    await user.click(within(form).getByRole('button', { name: '추가' }));
    expect(within(form).getByRole('alert').textContent).toBe(
      'color.brand와 CSS 변수 이름(--color-brand)이 겹칩니다',
    );
    expect(ops(dispatch)).toEqual([]);
  });

  it('closes the form with 취소 without an op', async () => {
    const { dispatch, user } = setup();
    await user.click(screen.getByRole('button', { name: '토큰 추가' }));
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('form')).toBeNull();
    expect(ops(dispatch)).toEqual([]);
  });
});

describe('TokenPanel edit', () => {
  it('changes a value with Enter, and a color with the picker', async () => {
    const { dispatch, store, user } = setup();
    const brand = await openRow(user, 'color.brand');
    const value = within(brand).getByLabelText('값') as HTMLInputElement;
    expect(value.value).toBe('#2357d9');
    await user.clear(value);
    await user.type(value, '#d92357{Enter}');
    fireEvent.change(within(row('color.brand')).getByLabelText('color.brand 색 고르기'), {
      target: { value: '#00ff00' },
    });
    expect(ops(dispatch)).toEqual([
      { t: 'setToken', name: 'color.brand', value: { type: 'color', value: '#d92357' } },
      { t: 'setToken', name: 'color.brand', value: { type: 'color', value: '#00ff00' } },
    ]);
    expect(store.getState().doc.tokens['color.brand']).toEqual({ type: 'color', value: '#00ff00' });
  });

  it('turns off 종류 for a token in use, saying where, and converts an unused one', async () => {
    const { dispatch, user } = setup();
    const brand = await openRow(user, 'color.brand');
    const kind = within(brand).getByLabelText('종류') as HTMLSelectElement;
    expect(kind.disabled).toBe(true);
    expect(kind.title).toBe('2곳에서 쓰는 중이라 종류를 바꿀 수 없습니다');
    const space = await openRow(user, 'space.4');
    const spaceKind = within(space).getByLabelText('종류') as HTMLSelectElement;
    expect(spaceKind.disabled).toBe(false);
    expect(spaceKind.title).toBe('');
    await user.selectOptions(spaceKind, 'number-none');
    expect(ops(dispatch)).toEqual([
      { t: 'setToken', name: 'space.4', value: { type: 'number', value: 16, unit: 'none' } },
    ]);
  });

  it('renames with one renameToken that one undo takes back', async () => {
    const { dispatch, store, user } = setup();
    const brand = await openRow(user, 'color.brand');
    const name = within(brand).getByLabelText('이름') as HTMLInputElement;
    await user.clear(name);
    await user.type(name, 'color.accent{Enter}');
    expect(ops(dispatch)).toEqual([{ t: 'renameToken', from: 'color.brand', to: 'color.accent' }]);
    expect(store.getState().doc.nodes['label']?.style.color).toEqual({ token: 'color.accent' });
    expect(store.getState().undoStack).toHaveLength(1);
    // The renamed row stays open.
    expect(within(row('color.accent')).getByLabelText('이름')).toBeTruthy();
    act(() => {
      store.getState().undo();
    });
    expect(Object.keys(store.getState().doc.tokens).sort()).toEqual([
      'color.brand',
      'font.body',
      'space.4',
    ]);
    expect(store.getState().doc.nodes['box']?.style.background).toEqual({ token: 'color.brand' });
  });

  it('refuses a bad new name under the field without an op', async () => {
    const { dispatch, user } = setup();
    const brand = await openRow(user, 'color.brand');
    const name = within(brand).getByLabelText('이름') as HTMLInputElement;
    await user.clear(name);
    await user.type(name, 'space.4{Enter}');
    expect(within(row('color.brand')).getByText('같은 이름의 토큰이 있습니다')).toBeTruthy();
    expect(name.value).toBe('space.4');
    expect(ops(dispatch)).toEqual([]);
  });

  it('shows the Korean sentence in an alert when the document refuses an edit', async () => {
    const { store, user } = setup();
    store.setState({
      dispatch: () => ({ ok: false, error: new OpError('TOKEN_TYPE_IN_USE', 'x') }),
    });
    const space = await openRow(user, 'space.4');
    await user.selectOptions(within(space).getByLabelText('종류'), 'string');
    expect(within(row('space.4')).getByRole('alert').textContent).toBe(
      '쓰는 곳이 있는 토큰은 종류를 바꿀 수 없습니다',
    );
  });
});

describe('TokenPanel delete', () => {
  it('deletes a token nobody uses at once', async () => {
    const { dispatch, user } = setup();
    await openRow(user, 'font.body');
    await user.click(screen.getByRole('button', { name: 'font.body 삭제' }));
    expect(ops(dispatch)).toEqual([{ t: 'setToken', name: 'font.body', value: null }]);
    expect(screen.queryByTestId('token-delete-dialog')).toBeNull();
  });

  it('does not delete a token in use: the dialog lists where, with only 닫기', async () => {
    const { dispatch, user } = setup();
    await openRow(user, 'color.brand');
    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    const dialog = screen.getByTestId('token-delete-dialog');
    expect(dialog.textContent).toContain('이 토큰을 2곳에서 쓰는 중이라 지울 수 없습니다');
    expect(
      within(dialog)
        .getAllByTestId('token-delete-override')
        .map((item) => item.textContent),
    ).toEqual(['HomeHello글자색', 'UserRow 원본Stack배경색']);
    expect(within(dialog).getAllByRole('button', { name: /닫기|취소|삭제/ })).toHaveLength(1);
    expect(ops(dispatch)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: '닫기' }));
    expect(screen.queryByTestId('token-delete-dialog')).toBeNull();
  });

  it('a row in the dialog closes it, shows that node’s surface and selects the node', async () => {
    const { store, user } = setup();
    await openRow(user, 'color.brand');
    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    const items = screen.getAllByTestId('token-delete-override');
    await user.click(within(items[1]!).getByRole('button'));
    expect(screen.queryByTestId('token-delete-dialog')).toBeNull();
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'cmp_row' });
    expect(selectionStore.getState().selected).toEqual(['box']);

    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    await user.click(
      within(screen.getAllByTestId('token-delete-override')[0]!).getByRole('button'),
    );
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(selectionStore.getState().selected).toEqual(['label']);
  });

  it('says so in an alert and keeps the selection when the row cannot take you there', async () => {
    const { store, user } = setup();
    act(() => selectionStore.getState().select(['label'], 'replace'));
    await openRow(user, 'color.brand');
    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    // A drag (a transaction) is going on: setSurface refuses.
    act(() => {
      expect(store.getState().beginTransaction('끌기').ok).toBe(true);
    });
    await user.click(
      within(screen.getAllByTestId('token-delete-override')[1]!).getByRole('button'),
    );
    expect(screen.queryByTestId('token-delete-dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(GO_TO_FAILED);
    expect(GO_TO_FAILED).toBe('그 위치로 이동할 수 없습니다');
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(selectionStore.getState().selected).toEqual(['label']);

    // Once the drag ends the same row works, and the alert goes.
    act(() => {
      store.getState().cancelTransaction();
    });
    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    await user.click(
      within(screen.getAllByTestId('token-delete-override')[1]!).getByRole('button'),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'cmp_row' });
    expect(selectionStore.getState().selected).toEqual(['box']);
  });

  it('lists 20 places and counts the rest', async () => {
    const doc = tokenDocument();
    const ids = Array.from({ length: 21 }, (_, i) => `u${i}`);
    for (const id of ids) {
      doc.nodes[id] = frame(id, { style: { background: { token: 'color.brand' } } });
    }
    doc.nodes['root'] = {
      ...doc.nodes['root']!,
      children: [...doc.nodes['root']!.children, ...ids],
    };
    const { user } = setup(doc);
    await openRow(user, 'color.brand');
    await user.click(screen.getByRole('button', { name: 'color.brand 삭제' }));
    expect(screen.getAllByTestId('token-delete-override')).toHaveLength(20);
    expect(screen.getByTestId('token-delete-more').textContent).toBe('외 3곳');
  });
});

describe('TokenPanel while its tab is hidden', () => {
  function setupShown(visible: boolean) {
    const store = createEditorStore({ doc: tokenDocument() });
    const panel = (shown: boolean) => (
      <EditorStoreProvider store={store}>
        <TokenPanel visible={shown} />
      </EditorStoreProvider>
    );
    const { rerender } = render(panel(visible));
    return { store, show: (shown: boolean) => rerender(panel(shown)), user: userEvent.setup() };
  }
  const count = (name: string) => within(row(name)).getByTestId('token-usage-count').textContent;
  const useSpace = (store: ReturnType<typeof createEditorStore>) =>
    act(() => {
      const op: Op = { t: 'setStyle', id: 'label', patch: { paddingTop: { token: 'space.4' } } };
      expect(store.getState().dispatch(op).ok).toBe(true);
    });

  it('counts every token in one pass per document while shown', () => {
    countSpy.mockClear();
    const { store } = setupShown(true);
    expect(countSpy).toHaveBeenCalledTimes(1);
    expect(count('color.brand')).toBe('2곳');
    expect(count('space.4')).toBe('0곳');
    useSpace(store);
    expect(countSpy).toHaveBeenCalledTimes(2);
    expect(count('space.4')).toBe('1곳');
  });

  it('does not count on document changes while hidden, and counts the new document once shown', async () => {
    const { store, show, user } = setupShown(true);
    await openRow(user, 'space.4');
    show(false);
    countSpy.mockClear();
    useSpace(store);
    act(() => {
      store.getState().dispatch({ t: 'setToken', name: 'font.body', value: null });
    });
    expect(countSpy).not.toHaveBeenCalled();
    show(true);
    expect(countSpy).toHaveBeenCalledTimes(1);
    expect(count('space.4')).toBe('1곳');
    expect(screen.queryAllByTestId('token-row').map((el) => el.dataset['token'])).toEqual([
      'color.brand',
      'space.4',
    ]);
    // The row opened before the tab was hidden is still open.
    expect(within(row('space.4')).getByLabelText('이름')).toBeTruthy();
  });

  it('draws and counts nothing when it starts hidden', () => {
    countSpy.mockClear();
    const { store } = setupShown(false);
    useSpace(store);
    expect(countSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('token-panel')).toBeNull();
  });
});
