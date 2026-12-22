import { createEmptyDocument, type CanvasDocument } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore } from '../canvas/canvasStore';
import { Palette } from '../palette/Palette';
import { staticPaletteSource } from '../palette/paletteSource';
import { ProjectIdContext } from '../shell/projectId';
import { createEditorStore, EditorStoreProvider, type EditorStore } from '../store';
import type { PackAddFetch, PackAdderTimers, PackFetchResponse } from './buildRequests';
import { SIZE_ERROR, SOURCE_NAME_ERROR, type SourceResult } from './componentRegister';
import {
  ComponentRegisterDialog,
  EMPTY_TITLE,
  NO_COMPONENTS_TITLE,
} from './ComponentRegisterDialog';
import { PREVIEW_MIN_HEIGHT } from './RegisterPreview';
import { acmeSource, pinnedPack, TEST_REF } from './registerTestData';

const answer = (status: number, body: unknown): PackFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** Every wait over at once: polls follow each other without delay. */
const instantTimers: PackAdderTimers = {
  setTimeout: (callback) => globalThis.setTimeout(callback, 0),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface Server {
  sources: string[];
  results: Record<string, SourceResult>;
  upload?: PackFetchResponse;
  build?: PackFetchResponse;
  poll?: PackFetchResponse;
}

function fakeFetch(server: Server) {
  const calls: string[] = [];
  const fetch: PackAddFetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (url === '/api/projects/p1/sources') return answer(200, { sources: server.sources });
    const discover = /\/sources\/([^/]+)\/discover$/.exec(url);
    if (discover !== null) return answer(200, server.results[discover[1]!]);
    if (method === 'POST' && url.startsWith('/api/projects/p1/sources/')) {
      return server.upload ?? answer(500, {});
    }
    if (method === 'POST' && url === '/api/projects/p1/pack/builds') {
      return server.build ?? answer(202, { jobId: 'j', state: 'queued' });
    }
    if (url === '/api/packs/builds/j') return server.poll ?? answer(200, { state: 'running' });
    return answer(404, {});
  };
  return { fetch, calls };
}

/** A page with one StatusBadge of the pinned project pack. */
function usedDocument(): CanvasDocument {
  const doc = createEmptyDocument();
  const root = doc.nodes[Object.values(doc.pages)[0]!.root]!;
  doc.nodes['b1'] = {
    id: 'b1',
    kind: 'instance',
    component: { source: 'pack', pack: 'project', name: 'StatusBadge' },
    props: {},
    layout: { mode: 'none' },
    style: {},
    children: [],
  };
  root.children.push('b1');
  doc.packs = { project: TEST_REF };
  return doc;
}

afterEach(() => {
  canvasStore.setState({ packs: {}, loadedPackData: [] });
});

function setup(server: Server, editor: EditorStore = createEditorStore()) {
  const { fetch, calls } = fakeFetch(server);
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <EditorStoreProvider store={editor}>
      <ComponentRegisterDialog
        projectId="p1"
        onClose={onClose}
        fetch={fetch}
        timers={instantTimers}
      />
    </EditorStoreProvider>,
  );
  return { onClose, user, calls, editor };
}

const row = (name: string) =>
  screen.getAllByTestId('register-row').find((item) => item.dataset['name'] === name)!;
const button = (name: string) => screen.getByRole('button', { name });

describe('ComponentRegisterDialog', () => {
  it('is a modal dialog titled 컴포넌트 등록 that closes on Escape', async () => {
    const { onClose, user } = setup({ sources: [], results: {} });
    const dialog = screen.getByRole('dialog', { name: '컴포넌트 등록' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(button('닫기'));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state with the guide when there are no sources', async () => {
    setup({ sources: [], results: {} });
    const empty = await screen.findByTestId('register-empty');
    expect(empty.textContent).toContain(EMPTY_TITLE);
    expect(empty.textContent).toContain(
      '컴포넌트 소스를 zip으로 올리세요. zip 안의 .tsx 파일에서 export한 React 컴포넌트를 찾습니다. @/ 경로를 쓰면 tsconfig.json을, 외부 패키지를 쓰면 package.json도 함께 넣으세요.',
    );
    expect(button('미리보기').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('register-block').textContent).toBe('등록할 컴포넌트를 고르세요');
  });

  it('lists each source with its components, hidden props and problems', async () => {
    setup({ sources: ['acme'], results: { acme: acmeSource() } });
    const group = await screen.findByTestId('register-source');
    expect(group.querySelector('summary')!.textContent).toBe('acme · 파일 4개 · 컴포넌트 2개');
    const badge = row('StatusBadge');
    expect(badge.textContent).toContain('src/vendor/acme/src/components/StatusBadge.tsx');
    expect(within(badge).getByLabelText('표시 이름')).toHaveProperty('value', '상태 배지');
    expect(within(badge).getByLabelText('분류')).toHaveProperty('value', 'acme');
    expect(within(badge).getByLabelText('tone 노출')).toHaveProperty('checked', true);
    expect(within(badge).getByText('style — 숨김: 지원하지 않는 타입')).toBeTruthy();
    expect(within(badge).queryByLabelText('style 노출')).toBeNull();
    expect(group.textContent).toContain('src/vendor/acme/src/x.tsx: export가 없습니다');
    expect(screen.queryByTestId('register-block')).toBeNull();
  });

  it('shows a source’s warnings as a status notice without blocking, and no notice without any', async () => {
    const warning = '이 소스는 Tailwind 3을 씁니다. shadcn 팩은 Tailwind 4로 따로 컴파일합니다';
    setup({
      sources: ['acme', 'plain'],
      results: {
        acme: { ...acmeSource(), warnings: [warning] },
        plain: { ...acmeSource(), name: 'plain', components: [] },
      },
    });
    await vi.waitFor(() => expect(screen.getAllByTestId('register-source')).toHaveLength(2));
    const [acme, plain] = screen.getAllByTestId('register-source');
    expect(within(acme!).getByRole('status').textContent).toBe(warning);
    expect(within(plain!).queryByRole('status')).toBeNull();
    expect(screen.queryByTestId('register-block')).toBeNull();
  });

  it('flags a bad size and a blank category and blocks 미리보기 and 등록', async () => {
    const { user, calls } = setup({ sources: ['acme'], results: { acme: acmeSource() } });
    await screen.findByTestId('register-source');
    const width = within(row('Card')).getByLabelText('기본 너비');
    await user.clear(width);
    await user.type(width, 'abc');
    expect(within(row('Card')).getByText(SIZE_ERROR)).toBeTruthy();
    expect(width.getAttribute('aria-invalid')).toBe('true');
    await user.clear(within(row('Card')).getByLabelText('분류'));
    expect(within(row('Card')).getByText('분류를 쓰세요')).toBeTruthy();
    expect(button('등록').getAttribute('aria-disabled')).toBe('true');
    await user.click(button('미리보기'));
    expect(calls.some((call) => call.startsWith('POST'))).toBe(false);
    // Unchecked, the row no longer blocks.
    await user.click(within(row('Card')).getByLabelText('Card 등록'));
    expect(button('미리보기').getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps a row the document uses checked, saying how many use it', async () => {
    canvasStore.setState({
      loadedPackData: [{ id: 'project', ...pinnedPack() } as unknown as ComponentPack<null>],
    });
    const { user } = setup(
      { sources: ['acme'], results: { acme: acmeSource() } },
      createEditorStore({ doc: usedDocument() }),
    );
    await screen.findByTestId('register-source');
    const check = within(row('StatusBadge')).getByLabelText('StatusBadge 등록');
    expect(check.getAttribute('aria-disabled')).toBe('true');
    expect(row('StatusBadge').textContent).toContain('사용 중 1개');
    await user.click(check);
    expect(check).toHaveProperty('checked', true);
    expect(within(row('Card')).getByLabelText('Card 등록')).toHaveProperty('checked', false);
  });

  it('waits for the pinned project pack before 미리보기 and 등록, then locks the row in use', async () => {
    canvasStore.setState({ packs: { project: { state: 'loading' } } });
    const { user, calls } = setup(
      { sources: ['acme'], results: { acme: acmeSource() } },
      createEditorStore({ doc: usedDocument() }),
    );
    await screen.findByTestId('register-source');
    expect(screen.getByTestId('register-block').textContent).toBe(
      '고정된 프로젝트 팩을 불러오는 중입니다',
    );
    expect(button('미리보기').getAttribute('aria-disabled')).toBe('true');
    expect(button('등록').getAttribute('aria-disabled')).toBe('true');
    await user.click(button('미리보기'));
    await user.click(button('등록'));
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([]);

    act(() => {
      canvasStore.setState({ packs: { project: { state: 'failed', message: 'x' } } });
    });
    expect(screen.getByTestId('register-block').textContent).toBe(
      '고정된 프로젝트 팩을 불러오지 못했습니다',
    );

    act(() => {
      canvasStore.setState({
        packs: { project: { state: 'loaded' } },
        loadedPackData: [{ id: 'project', ...pinnedPack() } as unknown as ComponentPack<null>],
      });
    });
    expect(screen.queryByTestId('register-block')).toBeNull();
    expect(button('미리보기').getAttribute('aria-disabled')).toBeNull();
    const check = within(row('StatusBadge')).getByLabelText('StatusBadge 등록');
    expect(check.getAttribute('aria-disabled')).toBe('true');
    expect(within(row('StatusBadge')).getByLabelText('분류')).toHaveProperty('value', '상태');
    expect(within(row('Card')).getByLabelText('Card 등록')).toHaveProperty('checked', false);
  });

  it('fills the source name from the zip, checks it, and offers 바꾸기 for a known name', async () => {
    const { user } = setup({ sources: ['acme'], results: { acme: acmeSource() } });
    await screen.findByTestId('register-source');
    await user.upload(screen.getByLabelText('zip 파일'), new File(['PK'], 'My Lib.zip'));
    const name = screen.getByLabelText('소스 이름');
    expect(name).toHaveProperty('value', 'my-lib');
    expect(button('올리기').getAttribute('aria-disabled')).toBeNull();

    await user.clear(name);
    await user.type(name, '-Bad');
    expect(screen.getByText(SOURCE_NAME_ERROR)).toBeTruthy();
    expect(button('올리기').getAttribute('aria-disabled')).toBe('true');

    await user.clear(name);
    await user.type(name, 'acme');
    expect(button('바꾸기')).toBeTruthy();
    expect(screen.getByText('기존 acme 소스를 바꿉니다')).toBeTruthy();
  });

  it('uploads, shows a source without components as its own empty state, and says upload errors', async () => {
    const empty: SourceResult = {
      name: 'empty',
      files: 1,
      components: [],
      problems: [{ file: 'src/vendor/empty/a.tsx', message: 'React 컴포넌트가 아닙니다' }],
      dependencies: {},
      warnings: [],
    };
    const server: Server = { sources: [], results: {}, upload: answer(200, empty) };
    const { user } = setup(server);
    await screen.findByTestId('register-empty');
    await user.upload(screen.getByLabelText('zip 파일'), new File(['PK'], 'empty.zip'));
    await user.click(button('올리기'));
    const group = await screen.findByTestId('register-source');
    expect(screen.queryByTestId('register-empty')).toBeNull();
    expect(within(group).getByTestId('register-source-empty').textContent).toContain(
      NO_COMPONENTS_TITLE,
    );
    expect(group.textContent).toContain('src/vendor/empty/a.tsx: React 컴포넌트가 아닙니다');

    server.upload = answer(400, { error: 'UNSAFE_ZIP_ENTRY', entry: '../../etc' });
    await user.upload(screen.getByLabelText('zip 파일'), new File(['PK'], 'x.zip'));
    await user.click(button('올리기'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '안전하지 않은 경로가 들어 있습니다: ../../etc',
    );
  });

  it('shows 빌드 중… then a failed build with its log', async () => {
    const server: Server = { sources: ['acme'], results: { acme: acmeSource() } };
    const { user } = setup(server);
    await screen.findByTestId('register-source');
    await user.click(button('미리보기'));
    expect((await screen.findByTestId('register-building')).textContent).toBe('빌드 중…');
    expect(button('등록').getAttribute('aria-disabled')).toBe('true');
    act(() => {
      server.poll = answer(200, {
        state: 'failed',
        error: { code: 'BUNDLE_FAILED', message: 'esbuild failed' },
        log: 'x Could not resolve',
      });
    });
    const failed = await screen.findByTestId('register-build-failed');
    expect(within(failed).getByRole('alert').textContent).toBe(
      '팩을 만들지 못했습니다: BUNDLE_FAILED — esbuild failed',
    );
    expect(failed.querySelector('summary')!.textContent).toBe('빌드 로그');
    expect(failed.querySelector('pre')!.textContent).toBe('x Could not resolve');
  });

  it('shows the dependencies and the preview frame of a successful build, then registers', async () => {
    const server: Server = {
      sources: ['acme'],
      results: { acme: acmeSource() },
      poll: answer(200, { state: 'succeeded', ref: TEST_REF, dependencies: { clsx: '2.1.1' } }),
    };
    const { user, onClose, editor, calls } = setup(server);
    await screen.findByTestId('register-source');
    await user.click(button('미리보기'));
    const preview = await screen.findByTestId('register-preview');
    expect(within(preview).getByRole('list', { name: '고정된 외부 패키지' }).textContent).toBe(
      'clsx 2.1.1',
    );
    const frame = screen.getByTestId('register-preview-frame');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    // The runtime has not said how tall the page is yet (contentHeight 0).
    expect(frame.style.height).toBe(`${PREVIEW_MIN_HEIGHT}px`);
    expect(PREVIEW_MIN_HEIGHT).toBe(160);
    expect(editor.getState().undoStack).toEqual([]);

    await user.click(button('등록'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(editor.getState().doc.packs).toEqual({ project: TEST_REF });
    expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
  });
});

describe('등록 over another pinned version (T4.8)', () => {
  const OLD = { ...TEST_REF, version: '1.0.0-r000000000000' };
  /** The built version: StatusBadge without `text`. */
  const NEW_PACK_JSON = JSON.stringify({
    id: 'project',
    version: TEST_REF.version,
    dependencies: {},
    components: [
      {
        component: null,
        manifest: {
          name: 'StatusBadge',
          category: '상태',
          importPath: '@/vendor/acme/src/components/StatusBadge',
          props: { onClick: { type: 'event', signature: '() => void' } },
          style: { target: 'className' },
          defaultSize: { width: 120, height: 'hug' },
          canHaveChildren: false,
        },
      },
    ],
  });

  function setupPinned() {
    const doc = usedDocument();
    doc.packs = { project: OLD };
    doc.nodes['b1'] = { ...doc.nodes['b1']!, props: { text: '안녕' } };
    const editor = createEditorStore({ doc });
    canvasStore.setState({
      packs: { project: { state: 'loaded' } },
      loadedPackData: [
        { id: 'project', version: OLD.version, ...pinnedPack() } as unknown as ComponentPack<null>,
      ],
    });
    const { fetch } = fakeFetch({
      sources: ['acme'],
      results: { acme: acmeSource() },
      poll: answer(200, { state: 'succeeded', ref: TEST_REF }),
    });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <EditorStoreProvider store={editor}>
        <ComponentRegisterDialog
          projectId="p1"
          onClose={onClose}
          fetch={fetch}
          packFetch={async () => ({ ok: true, status: 200, text: async () => NEW_PACK_JSON })}
          timers={instantTimers}
        />
      </EditorStoreProvider>,
    );
    return { editor, onClose, user };
  }

  it('stacks 팩 업그레이드 inside the dialog; Escape closes only it, and 업그레이드 closes both', async () => {
    const { editor, onClose, user } = setupPinned();
    await screen.findByTestId('register-source');
    await user.click(button('등록'));
    const upgrade = await screen.findByRole('dialog', { name: '팩 업그레이드' });
    const register = screen.getByRole('dialog', { name: '컴포넌트 등록' });
    expect(register.contains(upgrade)).toBe(true);
    expect(within(upgrade).getByTestId('pack-upgrade-versions').textContent).toBe(
      `프로젝트 ${OLD.version} → ${TEST_REF.version}`,
    );
    expect(within(upgrade).getByTestId('pack-upgrade-row').textContent).toContain(
      '속성 text이(가) 없어져 값을 지웁니다',
    );
    expect(document.activeElement).toBe(within(upgrade).getByRole('button', { name: '취소' }));

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '팩 업그레이드' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '컴포넌트 등록' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(editor.getState().doc.packs).toEqual({ project: OLD });

    await user.click(button('등록'));
    const again = await screen.findByRole('dialog', { name: '팩 업그레이드' });
    await user.click(within(again).getByRole('button', { name: '업그레이드' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(editor.getState().doc.packs).toEqual({ project: TEST_REF });
    expect(editor.getState().doc.nodes['b1']?.props).toEqual({});
    expect(editor.getState().undoStack.map((entry) => entry.label)).toEqual(['컴포넌트 등록']);
  });
});

describe('the palette entry point', () => {
  const renderPalette = (projectId: string | null) => {
    render(
      <ProjectIdContext value={projectId}>
        <EditorStoreProvider store={createEditorStore()}>
          <Palette source={staticPaletteSource} query="" onQueryChange={() => {}} />
        </EditorStoreProvider>
      </ProjectIdContext>,
    );
  };

  it('opens the dialog next to 팩 추가 and gives focus back to the button on close', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(200, { sources: [] })),
    );
    const user = userEvent.setup();
    renderPalette('p1');
    const entry = button('컴포넌트 등록');
    expect(entry.getAttribute('aria-haspopup')).toBe('dialog');
    await user.click(entry);
    expect(screen.getByRole('dialog', { name: '컴포넌트 등록' })).toBeTruthy();
    await user.click(button('닫기'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(entry);
    vi.unstubAllGlobals();
  });

  it('is unavailable without an open project', async () => {
    const user = userEvent.setup();
    renderPalette(null);
    const entry = button('컴포넌트 등록');
    expect(entry.getAttribute('aria-disabled')).toBe('true');
    await user.click(entry);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
