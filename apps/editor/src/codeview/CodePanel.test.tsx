import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore } from '../canvas/canvasStore';
import { componentDocument } from '../canvas/componentTestDocument';
import { selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider, type EditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import type { CodegenClient, GenerateOutcome } from './codegenClient';
import {
  CodePanel,
  COMPONENT_NOT_GENERATED,
  componentFilePath,
  type CodePanelBlock,
} from './CodePanel';
import type { CodeFile, CodegenFailure } from './protocol';

const file = (path: string, content = `// ${path}`, kind: CodeFile['kind'] = 'generated') => ({
  path,
  content,
  kind,
});

const success = (files: CodeFile[], views: Record<string, string> = {}): GenerateOutcome => ({
  id: 1,
  ok: true,
  files,
  views,
});
const failure = (error: CodegenFailure): GenerateOutcome => ({ id: 1, ok: false, error });

/** A client that answers each generate with the next queued outcome (the last one repeats). */
function fakeClient(...outcomes: GenerateOutcome[]) {
  const generate = vi.fn<(doc: CanvasDocument, packs?: unknown) => Promise<GenerateOutcome | null>>(
    async () =>
      outcomes.length > 1 ? (outcomes.shift() as GenerateOutcome) : (outcomes[0] ?? null),
  );
  const client: CodegenClient = { generate, zip: vi.fn() };
  return { client, generate };
}

function renderPanel(
  client: CodegenClient,
  { doc = smallDocument(), active = true, blocked = null as CodePanelBlock } = {},
) {
  const store = createEditorStore();
  store.getState().loadDocument(doc);
  const view = render(
    <EditorStoreProvider store={store}>
      <CodePanel client={client} active={active} blocked={blocked} />
    </EditorStoreProvider>,
  );
  const rerender = (props: { active?: boolean; blocked?: CodePanelBlock }) =>
    view.rerender(
      <EditorStoreProvider store={store}>
        <CodePanel
          client={client}
          active={props.active ?? active}
          blocked={props.blocked === undefined ? blocked : props.blocked}
        />
      </EditorStoreProvider>,
    );
  return { store, rerender };
}

const shownPath = () => screen.getByTestId('codeview-content').getAttribute('data-path');
const filePaths = () => screen.getAllByTestId('codeview-file').map((b) => b.textContent);
/** Renames the label node so the document changes. */
const edit = (store: EditorStore, value: string) =>
  act(() => {
    store.getState().dispatch({ t: 'setText', id: 'label', text: value });
  });

const PAGE_FILES = [
  file('index.html', '<html>', 'developer'),
  file('src/App.tsx'),
  file('src/pages/Home/Home.view.tsx', 'export function HomeView() {}'),
];

afterEach(() => {
  act(() => selectionStore.getState().clear());
});

describe('CodePanel', () => {
  it('shows "생성 중…", then the files in path order with the page view file open', async () => {
    const { client, generate } = fakeClient(
      success(PAGE_FILES, { page_home: 'src/pages/Home/Home.view.tsx' }),
    );
    renderPanel(client);
    expect(screen.getByTestId('codeview-status').textContent).toBe('생성 중…');
    expect(screen.getByTestId('codeview-status').getAttribute('aria-live')).toBe('polite');
    await waitFor(() => expect(shownPath()).toBe('src/pages/Home/Home.view.tsx'));
    expect(screen.getByTestId('codeview-status').textContent).toBe('');
    expect(filePaths()).toEqual([
      'index.html개발자 파일',
      'src/App.tsx',
      'src/pages/Home/Home.view.tsx',
    ]);
    expect(screen.getByTestId('codeview-content').textContent).toBe(
      'export function HomeView() {}',
    );
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('opens the file clicked, and the first file once that file is gone', async () => {
    const user = userEvent.setup();
    const { client } = fakeClient(
      success(PAGE_FILES, { page_home: 'src/pages/Home/Home.view.tsx' }),
      success([file('index.html'), file('src/main.tsx')]),
    );
    const { store } = renderPanel(client);
    await waitFor(() => expect(shownPath()).toBe('src/pages/Home/Home.view.tsx'));
    await user.click(screen.getByRole('button', { name: 'src/App.tsx' }));
    expect(shownPath()).toBe('src/App.tsx');
    expect(screen.getByRole('button', { name: 'src/App.tsx' }).getAttribute('aria-current')).toBe(
      'true',
    );

    edit(store, 'changed');
    await waitFor(() => expect(filePaths()).toEqual(['index.html', 'src/main.tsx']));
    expect(shownPath()).toBe('index.html');
  });

  it('generates with the loaded packs, and again when they change', async () => {
    vi.useFakeTimers();
    const pack = { id: 'alpha', version: '1.0.0', components: [], dependencies: {} };
    try {
      const { client, generate } = fakeClient(success(PAGE_FILES));
      renderPanel(client);
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(generate.mock.lastCall?.[1]).toEqual([]);
      act(() => canvasStore.setState({ loadedPackData: [pack] }));
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.lastCall?.[1]).toEqual([pack]);
    } finally {
      act(() => canvasStore.setState({ loadedPackData: [] }));
      vi.useRealTimers();
    }
  });

  it('says 팩을 불러오는 중입니다 and generates nothing while a pinned pack has no loaded data, then generates', async () => {
    vi.useFakeTimers();
    const pack = { id: 'alpha', version: '1.1.0', components: [], dependencies: {} };
    try {
      // A re-pinned alpha on its way: loading, its old data already dropped.
      act(() =>
        canvasStore.setState({ packs: { alpha: { state: 'loading' } }, loadedPackData: [] }),
      );
      const { client, generate } = fakeClient(success(PAGE_FILES));
      renderPanel(client);
      await act(() => vi.advanceTimersByTimeAsync(600));
      expect(screen.getByTestId('codeview-blocked').textContent).toBe('팩을 불러오는 중입니다');
      expect(screen.queryByTestId('codeview-error')).toBeNull();
      expect(generate).not.toHaveBeenCalled();
      act(() =>
        canvasStore.setState({ packs: { alpha: { state: 'loaded' } }, loadedPackData: [pack] }),
      );
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(screen.queryByTestId('codeview-blocked')).toBeNull();
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.lastCall?.[1]).toEqual([pack]);
    } finally {
      act(() => canvasStore.setState({ packs: {}, loadedPackData: [] }));
      vi.useRealTimers();
    }
  });

  it('generates while another pack reloads with its data kept, or a pack failed', async () => {
    vi.useFakeTimers();
    const pack = { id: 'beta', version: '2.1.0', components: [], dependencies: {} };
    try {
      act(() =>
        canvasStore.setState({
          packs: { beta: { state: 'loading' }, gamma: { state: 'failed', message: 'x' } },
          loadedPackData: [pack],
        }),
      );
      const { client, generate } = fakeClient(success(PAGE_FILES));
      renderPanel(client);
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(screen.queryByTestId('codeview-blocked')).toBeNull();
      expect(generate).toHaveBeenCalledTimes(1);
    } finally {
      act(() => canvasStore.setState({ packs: {}, loadedPackData: [] }));
      vi.useRealTimers();
    }
  });

  it('regenerates 300 ms after the document changes, once for several quick edits', async () => {
    vi.useFakeTimers();
    try {
      const { client, generate } = fakeClient(success(PAGE_FILES));
      const { store } = renderPanel(client);
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(generate).toHaveBeenCalledTimes(1);
      edit(store, 'a');
      await act(() => vi.advanceTimersByTimeAsync(200));
      edit(store, 'ab');
      await act(() => vi.advanceTimersByTimeAsync(299));
      expect(generate).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.lastCall?.[0]).toBe(store.getState().doc);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the failure with the node and selects it on 캔버스에서 선택, keeping the previous result', async () => {
    const user = userEvent.setup();
    const { client } = fakeClient(
      success(PAGE_FILES),
      failure({ code: 'COMPONENT_NOT_FOUND', message: 'node b is not registered', nodeId: 'b' }),
      success([file('src/App.tsx')]),
    );
    const { store } = renderPanel(client);
    await waitFor(() => expect(screen.queryAllByTestId('codeview-file')).toHaveLength(3));

    edit(store, 'one');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('node b is not registered')).toBeTruthy();
    // nodeLabel: an unnamed column-stack frame is called Stack.
    expect(screen.getByTestId('codeview-error-node').textContent).toBe('원인 노드: Stack');
    expect(screen.getByTestId('codeview-previous').textContent).toBe('이전 결과');
    expect(screen.getAllByTestId('codeview-file')).toHaveLength(3);
    await user.click(within(alert).getByRole('button', { name: '캔버스에서 선택' }));
    expect(selectionStore.getState().selected).toEqual(['b']);

    edit(store, 'two');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByTestId('codeview-previous')).toBeNull();
    expect(filePaths()).toEqual(['src/App.tsx']);
  });

  it('names a deleted cause node by id, with no select button and no previous result', async () => {
    const { client } = fakeClient(
      failure({ code: 'COMPONENT_NOT_FOUND', message: 'gone', nodeId: 'n_gone' }),
    );
    renderPanel(client);
    const alert = await screen.findByRole('alert');
    expect(screen.getByTestId('codeview-error-node').textContent).toBe(
      '원인 노드: n_gone (지워짐)',
    );
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('codeview-previous')).toBeNull();
    expect(screen.queryByTestId('codeview-file')).toBeNull();
  });

  it('shows a failure with no node as the message only', async () => {
    const { client } = fakeClient(failure({ code: 'INTERNAL', message: 'Worker is not defined' }));
    renderPanel(client);
    const alert = await screen.findByRole('alert');
    expect(alert.firstElementChild?.textContent).toBe(
      '코드 생성기가 멈췄습니다. 탭을 다시 열면 다시 시도합니다.',
    );
    expect(screen.getByTestId('codeview-error-detail').tagName).toBe('CODE');
    expect(screen.getByTestId('codeview-error-detail').textContent).toBe('Worker is not defined');
    expect(screen.queryByTestId('codeview-error-node')).toBeNull();
  });

  it('says 코드를 만들지 못했습니다 for an error code it does not know', async () => {
    const { client } = fakeClient(failure({ code: 'SOMETHING_NEW', message: 'raw text' }));
    renderPanel(client);
    const alert = await screen.findByRole('alert');
    expect(alert.firstElementChild?.textContent).toBe('코드를 만들지 못했습니다.');
    expect(screen.getByTestId('codeview-error-detail').textContent).toBe('raw text');
  });

  it('tries again after a failed generation when the tab is shown again, and the error goes on success', async () => {
    const { client, generate } = fakeClient(
      failure({ code: 'INTERNAL', message: 'Worker is not defined' }),
      success(PAGE_FILES),
    );
    const { rerender } = renderPanel(client);
    await screen.findByRole('alert');
    expect(generate).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    rerender({ active: true });
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(filePaths()).toHaveLength(3);
  });

  it('does not generate a succeeded document again when the tab is shown again', async () => {
    const { client, generate } = fakeClient(success(PAGE_FILES));
    const { rerender } = renderPanel(client);
    await waitFor(() => expect(filePaths()).toHaveLength(3));
    rerender({ active: false });
    rerender({ active: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('shows 생성 중… while the document has changed since the shown result, even if a request just answered', async () => {
    vi.useFakeTimers();
    try {
      let answer: (outcome: GenerateOutcome) => void = () => {};
      const generate = vi.fn<(doc: CanvasDocument) => Promise<GenerateOutcome | null>>(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      const { store } = renderPanel({ generate, zip: vi.fn() });
      const status = () => screen.getByTestId('codeview-status').textContent;
      await act(() => vi.advanceTimersByTimeAsync(300));
      await act(async () => answer(success(PAGE_FILES)));
      expect(status()).toBe('');

      edit(store, 'a');
      // Within the debounce window: what is shown is from the old document.
      expect(status()).toBe('생성 중…');
      await act(() => vi.advanceTimersByTimeAsync(300));
      edit(store, 'ab');
      // The request for 'a' answers inside the debounce window for 'ab'.
      await act(async () => answer(success(PAGE_FILES)));
      expect(status()).toBe('생성 중…');
      await act(() => vi.advanceTimersByTimeAsync(300));
      await act(async () => answer(success(PAGE_FILES)));
      expect(status()).toBe('');
      expect(generate).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays on the first file after the chosen file went away and came back', async () => {
    const user = userEvent.setup();
    const { client } = fakeClient(
      success(PAGE_FILES, { page_home: 'src/pages/Home/Home.view.tsx' }),
      success([file('index.html'), file('src/main.tsx')]),
      success(PAGE_FILES, { page_home: 'src/pages/Home/Home.view.tsx' }),
    );
    const { store } = renderPanel(client);
    await waitFor(() => expect(filePaths()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'src/App.tsx' }));
    expect(shownPath()).toBe('src/App.tsx');

    edit(store, 'gone');
    await waitFor(() => expect(filePaths()).toHaveLength(2));
    expect(shownPath()).toBe('index.html');
    edit(store, 'back');
    await waitFor(() => expect(filePaths()).toHaveLength(3));
    // No click since: the panel does not jump back to src/App.tsx.
    expect(shownPath()).toBe('index.html');
  });

  it('marks the open file and scrolls its row into the list view', async () => {
    const scrolled: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      const { client } = fakeClient(
        success(PAGE_FILES, { page_home: 'src/pages/Home/Home.view.tsx' }),
      );
      renderPanel(client);
      const row = await screen.findByRole('button', { name: 'src/pages/Home/Home.view.tsx' });
      await waitFor(() => expect(scrolled.at(-1)).toBe(row));
      expect(row.getAttribute('aria-current')).toBe('true');
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
      expect(
        screen.getAllByTestId('codeview-file').filter((b) => b.hasAttribute('aria-current')),
      ).toHaveLength(1);
    } finally {
      if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('shows a document with no page: the app files, the first one open', async () => {
    const doc: CanvasDocument = { ...smallDocument(), pages: {}, nodes: {} };
    const { client } = fakeClient(success([file('index.html'), file('src/App.tsx')]));
    renderPanel(client, { doc });
    await waitFor(() => expect(shownPath()).toBe('index.html'));
    expect(filePaths()).toEqual(['index.html', 'src/App.tsx']);
  });

  it('shows an empty project (no files) without a file view', async () => {
    const { client } = fakeClient(success([]));
    renderPanel(client);
    await waitFor(() => expect(screen.getByTestId('codeview-status').textContent).toBe(''));
    expect(screen.queryByTestId('codeview-content')).toBeNull();
  });

  it('generates nothing while hidden, and starts when shown', async () => {
    const { client, generate } = fakeClient(success(PAGE_FILES));
    const { rerender } = renderPanel(client, { active: false });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(generate).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['loading', '프로젝트를 불러오는 중입니다'],
    ['failed', '문서를 불러오지 못했습니다.'],
  ] as const)('generates nothing while the project is %s and says so', async (blocked, text) => {
    const { client, generate } = fakeClient(success(PAGE_FILES));
    renderPanel(client, { blocked });
    expect(screen.getByTestId('codeview-blocked').textContent).toBe(text);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(generate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('codeview-file')).toBeNull();
  });
});

describe('CodePanel cause node label', () => {
  it('uses the node label (its name) for a node that still exists', async () => {
    const doc = smallDocument();
    const named: CanvasNode = { ...(doc.nodes['b'] as CanvasNode), meta: { name: '로그인 상자' } };
    const { client } = fakeClient(
      failure({ code: 'COMPONENT_NOT_FOUND', message: 'x', nodeId: 'b' }),
    );
    renderPanel(client, { doc: { ...doc, nodes: { ...doc.nodes, b: named } } });
    await screen.findByRole('alert');
    expect(screen.getByTestId('codeview-error-node').textContent).toBe('원인 노드: 로그인 상자');
  });
});

describe('CodePanel on a component original', () => {
  const ROW_FILE = 'src/components/UserRow/UserRow.tsx';
  const VIEWS = { page_home: 'src/pages/Home/Home.view.tsx' };

  it('opens the component file by default, and the page view again back on the page', async () => {
    const { client } = fakeClient(success([...PAGE_FILES, file(ROW_FILE)], VIEWS));
    const { store } = renderPanel(client, { doc: componentDocument() });
    await waitFor(() => expect(shownPath()).toBe('src/pages/Home/Home.view.tsx'));
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    expect(shownPath()).toBe(ROW_FILE);
    expect(screen.getByTestId('codeview-status').textContent).toBe('');
    act(() => void store.getState().setSurface({ kind: 'page' }));
    expect(shownPath()).toBe('src/pages/Home/Home.view.tsx');
  });

  it('says no code was made for a component the page does not use, showing the page view', async () => {
    const { client } = fakeClient(success(PAGE_FILES, VIEWS));
    const { store } = renderPanel(client, { doc: componentDocument() });
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    await waitFor(() => expect(shownPath()).toBe('src/pages/Home/Home.view.tsx'));
    expect(screen.getByTestId('codeview-status').textContent).toBe(COMPONENT_NOT_GENERATED);
    expect(COMPONENT_NOT_GENERATED).toBe(
      '이 컴포넌트는 페이지에서 쓰이지 않아 코드가 만들어지지 않았습니다',
    );
  });

  it('keeps a file the user chose when the surface changes', async () => {
    const user = userEvent.setup();
    const { client } = fakeClient(success([...PAGE_FILES, file(ROW_FILE)], VIEWS));
    const { store } = renderPanel(client, { doc: componentDocument() });
    await waitFor(() => expect(shownPath()).toBe('src/pages/Home/Home.view.tsx'));
    await user.click(screen.getByRole('button', { name: 'src/App.tsx' }));
    act(() => void store.getState().setSurface({ kind: 'component', id: 'cmp_row' }));
    expect(shownPath()).toBe('src/App.tsx');
    expect(componentFilePath('UserRow')).toBe(ROW_FILE);
  });
});
