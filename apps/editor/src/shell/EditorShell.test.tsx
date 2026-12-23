import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CanvasDocument } from '@linkly/ir';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { detachErrorStore, extractDialogStore } from '../components/componentActions';
import { staticPaletteSource } from '../palette/paletteSource';
import type { Persistence, PersistenceState } from '../persistence';
import { selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, text } from '../store/testDocument';
import { EditorShell } from './EditorShell';

/** root ─ t1, t2, inst (instance of UserRow: cr ─ cr_t) */
function componentDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['t1', 't2', 'inst'] }),
      t1: text('t1', 'One'),
      t2: text('t2', 'Two'),
      inst: frame('inst', {
        kind: 'instance',
        component: { source: 'local', id: 'c_row' },
        layout: { mode: 'none' },
      }),
      cr: frame('cr', { children: ['cr_t'] }),
      cr_t: text('cr_t', 'Inside'),
    },
    components: { c_row: { id: 'c_row', name: 'UserRow', root: 'cr', props: [] } },
    tokens: {},
  };
}

const label = () => screen.getByTestId('canvas-label').textContent;
const radio = (name: string) => screen.getByRole('radio', { name });

describe('EditorShell', () => {
  it('shows the top bar, panels and their empty states', () => {
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    expect(screen.getByRole('heading', { level: 1, name: 'Linkly Canvas' })).toBeTruthy();
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
    expect(screen.getByTestId('inspector-empty')).toBeTruthy();
    expect(screen.getAllByTestId('palette-item')).toHaveLength(staticPaletteSource.list().length);
  });

  it('changes the canvas label when another breakpoint is picked', async () => {
    const user = userEvent.setup();
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    expect(label()).toBe('Desktop · 1440px');
    expect(radio('Desktop').getAttribute('aria-checked')).toBe('true');

    await user.click(radio('Tablet'));
    expect(label()).toBe('Tablet · 768px');
    expect(radio('Tablet').getAttribute('aria-checked')).toBe('true');
    expect(radio('Desktop').getAttribute('aria-checked')).toBe('false');

    await user.click(radio('Mobile'));
    expect(label()).toBe('Mobile · 375px');
  });

  it('moves the breakpoint with arrow keys and wraps from the last to the first', async () => {
    const user = userEvent.setup();
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    await user.click(radio('Mobile'));

    await user.keyboard('{ArrowRight}');
    expect(label()).toBe('Desktop · 1440px');
    expect(document.activeElement).toBe(radio('Desktop'));

    await user.keyboard('{ArrowLeft}');
    expect(label()).toBe('Mobile · 375px');
  });

  it('keeps the breakpoint when a non-arrow key is pressed', async () => {
    const user = userEvent.setup();
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    await user.click(radio('Tablet'));
    await user.keyboard('{Enter}');
    expect(label()).toBe('Tablet · 768px');
  });

  it('shows the zip export button and the 속성 | 코드 tabs, 속성 first', () => {
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    const zip = screen.getByRole('button', { name: 'zip 내보내기' }) as HTMLButtonElement;
    expect(zip.disabled).toBe(false);
    expect(screen.getByRole('tab', { name: '속성' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: '코드' }).getAttribute('aria-selected')).toBe('false');
    // The old placeholders are gone.
    expect(screen.queryByRole('button', { name: '코드 보기' })).toBeNull();
  });

  it('reports a zip failure from the given client next to the button', async () => {
    const user = userEvent.setup();
    const zip = vi.fn(async () => ({
      id: 1,
      ok: false as const,
      error: { code: 'INTERNAL', message: 'Worker is not defined' },
    }));
    render(<EditorShell codegenClient={{ generate: vi.fn(), zip }} />, {
      wrapper: EditorStoreProvider,
    });
    await user.click(screen.getByRole('button', { name: 'zip 내보내기' }));
    expect(zip).toHaveBeenCalledTimes(1);
    const error = screen.getByTestId('zip-export-error');
    expect(error.textContent).toBe('코드 생성기가 멈췄습니다. 탭을 다시 열면 다시 시도합니다.');
    expect(error.title).toBe('Worker is not defined');
  });

  it('shows the palette empty state when given an empty palette source', () => {
    render(<EditorShell paletteSource={{ list: () => [] }} />, { wrapper: EditorStoreProvider });
    expect(screen.getByTestId('palette-empty')).toBeTruthy();
    expect(screen.queryAllByTestId('palette-item')).toEqual([]);
  });

  it('offers the runtime palette by default: before it arrives only the layout presets can be used', () => {
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    const item = (name: string) => screen.getByRole('button', { name });
    expect(item('Stack').getAttribute('aria-disabled')).toBeNull();
    expect(item('Button').getAttribute('aria-disabled')).toBe('true');

    act(() =>
      canvasStore.setState({
        palette: [
          {
            pack: '@linkly/ui-kit',
            name: 'Chip',
            category: '기본',
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
            props: {},
          },
        ],
      }),
    );
    expect(screen.getAllByTestId('palette-item').map((i) => i.textContent)).toEqual([
      'Frame',
      'Stack',
      'Grid',
      'Chip',
    ]);
    expect(item('Chip').getAttribute('aria-disabled')).toBeNull();
    act(() => canvasStore.setState(initialCanvasState()));
  });

  it('toggles the left panel with ⌘\\ through the editor keymap', () => {
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    const toggle = () => screen.getByRole('button', { name: /^도구 모음 (접기|펼치기)$/ });
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens 컴포넌트로 만들기 with ⌘⌥K and detaches with ⌘⌥B, only when the canvas can edit', async () => {
    const store = createEditorStore({ doc: componentDoc() });
    render(
      <EditorStoreProvider store={store}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    act(() => selectionStore.getState().select(['t1', 't2']));
    // The runtime is not ready yet: the keys do nothing.
    fireEvent.keyDown(window, { key: '˚', code: 'KeyK', metaKey: true, altKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => canvasStore.setState({ status: 'ready' }));
    fireEvent.keyDown(window, { key: '˚', code: 'KeyK', metaKey: true, altKey: true });
    expect(screen.getByRole('dialog', { name: '컴포넌트로 만들기' })).toBeTruthy();
    expect(extractDialogStore.getState().request?.ids).toEqual(['t1', 't2']);
    await userEvent.setup().keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    // ⌘⌥B on a selected local instance: replaced by its tree, which becomes the selection.
    act(() => selectionStore.getState().select(['inst']));
    fireEvent.keyDown(window, { key: '∫', code: 'KeyB', ctrlKey: true, altKey: true });
    const { doc } = store.getState();
    expect(doc.nodes.inst).toBeUndefined();
    expect(selectionStore.getState().selected).toEqual([doc.nodes.root!.children[2]]);
    // ⌘⌥B on a node that is not an instance does nothing.
    const before = store.getState().doc;
    fireEvent.keyDown(window, { key: '∫', code: 'KeyB', metaKey: true, altKey: true });
    expect(store.getState().doc).toBe(before);
    act(() => {
      selectionStore.getState().clear();
      canvasStore.setState(initialCanvasState());
    });
  });

  it('opens a selected local instance with Enter and leaves with Escape, selecting it again', () => {
    const store = createEditorStore({ doc: componentDoc() });
    render(
      <EditorStoreProvider store={store}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    act(() => selectionStore.getState().select(['inst']));
    fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    expect(store.getState().surface).toEqual({ kind: 'component', id: 'c_row' });
    expect(screen.getByTestId('surface-banner-text').textContent).toBe(
      '컴포넌트 원본 편집 중 · UserRow · 인스턴스 1곳에 반영',
    );
    expect(screen.getByTestId('layers-surface').textContent).toBe('UserRow 원본');
    // The selection was the page's instance: gone in the original.
    expect(selectionStore.getState().selected).toEqual([]);

    // Inside: Escape goes up from cr_t to the original's root, clears, then goes out.
    act(() => selectionStore.getState().select(['cr_t']));
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(selectionStore.getState().selected).toEqual(['cr']);
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(selectionStore.getState().selected).toEqual([]);
    expect(store.getState().surface.kind).toBe('component');
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(store.getState().surface).toEqual({ kind: 'page' });
    expect(selectionStore.getState().selected).toEqual(['inst']);
    expect(screen.queryByTestId('surface-banner')).toBeNull();
    act(() => selectionStore.getState().clear());
  });

  it('keeps every key from the canvas while the dialog is open, wherever focus went', async () => {
    const store = createEditorStore({ doc: componentDoc() });
    render(
      <EditorStoreProvider store={store}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    act(() => {
      canvasStore.setState({ status: 'ready' });
      selectionStore.getState().select(['t1']);
    });
    const user = userEvent.setup();
    fireEvent.keyDown(window, { key: '˚', code: 'KeyK', metaKey: true, altKey: true });
    const dialog = screen.getByRole('dialog', { name: '컴포넌트로 만들기' });
    const before = store.getState().doc;

    // A click on the title keeps focus in the dialog instead of handing it to the page.
    const nameInput = screen.getByRole('textbox', { name: '이름' });
    expect(document.activeElement).toBe(nameInput);
    await user.click(screen.getByRole('heading', { name: '컴포넌트로 만들기' }));
    // The name field keeps focus: not the page, not the dialog box.
    expect(document.activeElement).toBe(nameInput);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Delete}{Meta>}z{/Meta}{ArrowRight}{ArrowDown}');
    // Keys sent to the page itself, as if focus had left the dialog.
    for (const init of [
      { key: 'Delete', code: 'Delete' },
      { key: 'z', code: 'KeyZ', metaKey: true },
      { key: 'ArrowRight', code: 'ArrowRight' },
      { key: '˚', code: 'KeyK', metaKey: true, altKey: true },
      { key: '∫', code: 'KeyB', metaKey: true, altKey: true },
    ]) {
      expect(fireEvent.keyDown(document.body, init)).toBe(true);
    }
    expect(store.getState().doc).toBe(before);
    expect(selectionStore.getState().selected).toEqual(['t1']);
    expect(extractDialogStore.getState().request?.ids).toEqual(['t1']);

    // Focus taken off the dialog comes back to it.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(dialog);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      selectionStore.getState().clear();
      canvasStore.setState(initialCanvasState());
    });
  });

  it('shows why ⌘⌥B failed in the instance’s section, until the selection changes', () => {
    const store = createEditorStore({ doc: componentDoc() });
    render(
      <EditorStoreProvider store={store}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    act(() => {
      canvasStore.setState({ status: 'ready' });
      selectionStore.getState().select(['inst']);
    });
    // A drag holds a transaction open: 분리 is refused.
    expect(store.getState().beginTransaction('drag').ok).toBe(true);
    const before = store.getState().doc;
    act(() => {
      fireEvent.keyDown(window, { key: '∫', code: 'KeyB', metaKey: true, altKey: true });
    });
    expect(store.getState().doc).toBe(before);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('분리하지 못했습니다');
    expect(screen.getByRole('button', { name: '분리' }).parentElement?.contains(alert)).toBe(true);
    expect(detachErrorStore.getState().errors).toEqual({ inst: expect.any(Object) });

    act(() => selectionStore.getState().select(['t1']));
    expect(detachErrorStore.getState().errors).toEqual({});
    act(() => selectionStore.getState().select(['inst']));
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => {
      selectionStore.getState().clear();
      canvasStore.setState(initialCanvasState());
    });
  });

  it('closes the dialog and forgets 분리 failures when unmounted, so a new editor gets its keys', () => {
    const first = render(
      <EditorStoreProvider store={createEditorStore({ doc: componentDoc() })}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    act(() => {
      canvasStore.setState({ status: 'ready' });
      selectionStore.getState().select(['t1']);
    });
    fireEvent.keyDown(window, { key: '˚', code: 'KeyK', metaKey: true, altKey: true });
    expect(extractDialogStore.getState().request).not.toBeNull();
    act(() => detachErrorStore.getState().report('inst', { message: '분리하지 못했습니다' }));
    first.unmount();
    expect(extractDialogStore.getState().request).toBeNull();
    expect(detachErrorStore.getState().errors).toEqual({});

    // A new editor (another route): no dialog, and Delete works.
    const store = createEditorStore({ doc: componentDoc() });
    render(
      <EditorStoreProvider store={store}>
        <EditorShell />
      </EditorStoreProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      canvasStore.setState({ status: 'ready' });
      selectionStore.getState().select(['t1']);
    });
    fireEvent.keyDown(document.body, { key: 'Delete', code: 'Delete' });
    expect(store.getState().doc.nodes.t1).toBeUndefined();
    act(() => {
      selectionStore.getState().clear();
      canvasStore.setState(initialCanvasState());
    });
  });

  it('throws when rendered without an EditorStoreProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<EditorShell />)).toThrow('inside <EditorStoreProvider>');
  });
});

/** A persistence whose state the test sets by hand. */
function fakePersistence(initial: Partial<PersistenceState> = {}) {
  let state: PersistenceState = {
    phase: 'ready',
    status: 'saved',
    projectId: null,
    notice: null,
    serverVersion: 0,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const persistence: Persistence = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    retry: vi.fn(),
    hasUnsavedChanges: () => false,
    flush: vi.fn(async () => true),
    listChangeSets: vi.fn(async () => []),
    closeChangeSet: vi.fn(async () => null),
    listOps: vi.fn(async () => ({ headSeq: 0, entries: [] })),
    createVersion: () => Promise.reject(new Error('unused')),
    listVersions: async () => [],
    getVersionDoc: () => Promise.reject(new Error('unused')),
    dispose: () => {},
  };
  const set = (patch: Partial<PersistenceState>) =>
    act(() => {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    });
  return { persistence, set };
}

const renderWith = (persistence: Persistence) =>
  render(<EditorShell persistence={persistence} />, { wrapper: EditorStoreProvider });

describe('EditorShell with persistence', () => {
  it('shows a loading canvas, then the canvas once the project is ready', () => {
    const { persistence, set } = fakePersistence({ phase: 'loading' });
    renderWith(persistence);
    expect(screen.getByTestId('canvas-loading').textContent).toBe('문서를 불러오는 중…');
    expect(screen.queryByTestId('canvas-empty')).toBeNull();
    expect(screen.getByTestId('save-status').textContent).toBe('불러오는 중…');
    // Nothing to export or generate yet.
    expect(
      (screen.getByRole('button', { name: 'zip 내보내기' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId('codeview-blocked').textContent).toBe('프로젝트를 불러오는 중입니다');

    set({ phase: 'ready' });
    expect(
      (screen.getByRole('button', { name: 'zip 내보내기' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByTestId('codeview-blocked')).toBeNull();
    expect(screen.queryByTestId('canvas-loading')).toBeNull();
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
    expect(screen.getByTestId('save-status').textContent).toBe('저장됨');
  });

  it.each([
    ['saved', '저장됨'],
    ['saving', '저장 중…'],
    ['offline', '오프라인 — 재시도 중'],
    ['error', '저장 실패'],
    ['conflict', '충돌'],
  ] as const)('shows status %s as "%s" in a polite live region', (status, label) => {
    const { persistence } = fakePersistence({ status });
    renderWith(persistence);
    const element = screen.getByTestId('save-status');
    expect(element.textContent).toBe(label);
    expect(element.getAttribute('aria-live')).toBe('polite');
  });

  it('offers 다시 불러오기 only in a conflict, and it calls reload', async () => {
    const user = userEvent.setup();
    const { persistence, set } = fakePersistence({ status: 'error' });
    renderWith(persistence);
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();

    set({ status: 'conflict' });
    expect(screen.getByText('다른 곳에서 바뀌었습니다')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(persistence.reload).toHaveBeenCalledTimes(1);
  });

  it('offers 다시 시도 only after a save error, and it calls retry', async () => {
    const user = userEvent.setup();
    const { persistence, set } = fakePersistence({ status: 'offline' });
    renderWith(persistence);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();

    set({ status: 'error' });
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(persistence.retry).toHaveBeenCalledTimes(1);
    expect(persistence.reload).not.toHaveBeenCalled();
  });

  it('hides the canvas after a failed load and 다시 불러오기 starts loading again', async () => {
    const user = userEvent.setup();
    const { persistence, set } = fakePersistence({ phase: 'failed', status: 'error' });
    renderWith(persistence);
    expect(screen.getByRole('alert').textContent).toContain('문서를 불러오지 못했습니다.');
    // Nothing to edit: the canvas is gone and the save error button belongs to a loaded project.
    expect(screen.queryByTestId('canvas-empty')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(persistence.start).toHaveBeenCalledTimes(1);

    set({ phase: 'ready', status: 'saved' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
  });

  it('shows the notice line when there is one, and none when it is null', () => {
    const { persistence, set } = fakePersistence({ notice: null });
    renderWith(persistence);
    expect(screen.queryByTestId('save-notice')).toBeNull();
    set({ notice: '요청한 프로젝트를 찾지 못해 새 프로젝트를 만들었습니다.' });
    expect(screen.getByTestId('save-notice').textContent).toContain('찾지 못해');
  });

  it('shows no save status without persistence', () => {
    render(<EditorShell />, { wrapper: EditorStoreProvider });
    expect(screen.queryByTestId('save-status')).toBeNull();
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
  });
});
