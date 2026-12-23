import type { PackRef } from '@linkly/ir';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Palette } from '../palette/Palette';
import { staticPaletteSource } from '../palette/paletteSource';
import { VIEWING_BLOCKED } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider, type EditorStore } from '../store';
import {
  BUILDS_DISABLED_TEXT,
  getPackAdder,
  type PackAddFetch,
  type PackAdder,
  type PackFetchResponse,
} from './packAdder';

const REF: PackRef = { version: '7.3.11', adapter: '0.1.0', sha256: 'b'.repeat(64) };
const MUI_ROW = {
  id: 'mui',
  adapterVersion: '0.1.0',
  version: '7.3.11',
  components: 10,
  label: 'MUI',
};

const answer = (status: number, body: unknown): PackFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** The row button says it cannot be used (aria-disabled), while staying focusable. */
const blocked = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true';

let adder: PackAdder | undefined;

afterEach(() => {
  adder?.dispose();
  adder = undefined;
});

/** The palette with a store whose adder answers the list with `rows` and builds with `post`. */
function renderPalette(
  post: () => Promise<PackFetchResponse>,
  options: { store?: EditorStore; list?: () => Promise<PackFetchResponse> } = {},
) {
  const store = options.store ?? createEditorStore();
  const fetch: PackAddFetch = (url, init) => {
    if (url === '/api/packs/adapters') {
      return options.list?.() ?? Promise.resolve(answer(200, { adapters: [MUI_ROW] }));
    }
    if (init?.method === 'POST') return post();
    return Promise.resolve(answer(404, {}));
  };
  adder = getPackAdder(store, { fetch });
  render(
    <EditorStoreProvider store={store}>
      <Palette source={staticPaletteSource} query="" onQueryChange={() => {}} />
    </EditorStoreProvider>,
  );
  return store;
}

const openPanel = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: '팩 추가' }));
  return screen.findByTestId('pack-add-row');
};

describe('PackAddPanel in the palette', () => {
  it('opens under 팩 추가 with one row per adapter; 닫기 and Esc close it', async () => {
    const user = userEvent.setup();
    renderPalette(() => new Promise(() => {}));
    const toggle = screen.getByRole('button', { name: '팩 추가' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('pack-add-panel')).toBeNull();

    const row = await openPanel(user);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(row.textContent).toContain('MUI 7.3.11 · 컴포넌트 10개');
    expect(blocked(within(row).getByRole('button', { name: '추가' }))).toBe(false);
    // Not a dialog: the palette search stays usable next to it.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('컴포넌트 검색')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '팩 목록 닫기' }));
    expect(screen.queryByTestId('pack-add-panel')).toBeNull();
    expect(document.activeElement).toBe(toggle);

    await openPanel(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('pack-add-panel')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('starts no build while a past version is shown', async () => {
    const user = userEvent.setup();
    const post = vi.fn(() => new Promise<PackFetchResponse>(() => {}));
    const store = renderPalette(post);
    act(() => {
      const { enterVersion, doc } = store.getState();
      enterVersion({ id: 'v', name: 'v1', seq: 0 }, { ...doc });
    });
    const button = within(await openPanel(user)).getByRole('button', { name: '추가' });
    expect(blocked(button)).toBe(true);
    expect(button.title).toBe(VIEWING_BLOCKED);
    await user.click(button);
    expect(post).not.toHaveBeenCalled();
  });

  it('shows 추가됨 (disabled) for a pack the document pins at the listed version and adapter', async () => {
    const user = userEvent.setup();
    const store = createEditorStore();
    expect(store.getState().dispatch({ t: 'setPack', id: 'mui', ref: REF }).ok).toBe(true);
    renderPalette(() => new Promise(() => {}), { store });
    const row = await openPanel(user);
    const button = within(row).getByRole('button', { name: '추가됨' });
    expect(blocked(button)).toBe(true);
  });

  it('shows 업그레이드 (old → new) for a pin at another version, waiting while its data is not loaded', async () => {
    const user = userEvent.setup();
    const store = createEditorStore();
    expect(
      store.getState().dispatch({ t: 'setPack', id: 'mui', ref: { ...REF, version: '6.1.0' } }).ok,
    ).toBe(true);
    const post = vi.fn(() => new Promise<PackFetchResponse>(() => {}));
    renderPalette(post, { store });
    const row = await openPanel(user);
    const button = within(row).getByRole('button', { name: /^업그레이드 \(6\.1\.0 → 7\.3\.11\)/ });
    expect(blocked(button)).toBe(true);
    expect(within(row).getByTestId('pack-upgrade-waiting').textContent).toBe(
      '고정된 팩을 불러오는 중입니다',
    );
    await user.click(button);
    expect(post).not.toHaveBeenCalled();

    // Once the canvas has the pinned version's pack.json, the button works.
    const data = { id: 'mui', version: '6.1.0', components: [], dependencies: {} };
    act(() => adder!.canvasStore.setState({ loadedPackData: [data] }));
    try {
      expect(blocked(button)).toBe(false);
      expect(within(row).queryByTestId('pack-upgrade-waiting')).toBeNull();
      await user.click(button);
      expect(post).toHaveBeenCalledTimes(1);
      expect(within(row).getByRole('button', { name: /^빌드 중…/ })).toBeTruthy();
    } finally {
      act(() => adder!.canvasStore.setState({ loadedPackData: [] }));
    }
  });

  it('shows 업그레이드 for a pin at the same version built by another adapter', async () => {
    const user = userEvent.setup();
    const store = createEditorStore();
    expect(
      store.getState().dispatch({ t: 'setPack', id: 'mui', ref: { ...REF, adapter: '0.0.9' } }).ok,
    ).toBe(true);
    renderPalette(() => new Promise(() => {}), { store });
    const row = await openPanel(user);
    expect(
      within(row).getByRole('button', { name: /^업그레이드 \(7\.3\.11 → 7\.3\.11\)/ }),
    ).toBeTruthy();
  });

  it('빌드 중… while building, then 추가됨 after the pin; undo brings 추가 back', async () => {
    const user = userEvent.setup();
    let release: (reply: PackFetchResponse) => void = () => {};
    const store = renderPalette(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const row = await openPanel(user);
    await user.click(within(row).getByRole('button', { name: '추가' }));
    const building = within(row).getByRole('button', { name: '빌드 중…' });
    expect(blocked(building)).toBe(true);
    expect(building.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      release(answer(200, { state: 'succeeded', ref: REF, cached: true }));
    });
    expect(blocked(within(row).getByRole('button', { name: '추가됨' }))).toBe(true);
    expect(store.getState().doc.packs).toEqual({ mui: REF });
    // The panel stays open.
    expect(screen.getByTestId('pack-add-panel')).toBeTruthy();

    act(() => {
      store.getState().undo();
    });
    expect(blocked(within(row).getByRole('button', { name: '추가' }))).toBe(false);
  });

  it('a failed build: an alert under the row and 추가 again', async () => {
    const user = userEvent.setup();
    renderPalette(async () => answer(500, { error: 'INTERNAL_ERROR' }));
    const row = await openPanel(user);
    await user.click(within(row).getByRole('button', { name: '추가' }));
    const alert = await within(row).findByRole('alert');
    expect(alert.textContent).toBe('팩 빌드 요청이 실패했습니다(500)');
    expect(blocked(within(row).getByRole('button', { name: '추가' }))).toBe(false);
  });

  it('추가 by keyboard keeps focus on the button, ignores presses while building, and Esc still closes', async () => {
    const user = userEvent.setup();
    let posts = 0;
    renderPalette(() => {
      posts += 1;
      return new Promise(() => {});
    });
    const row = await openPanel(user);
    const button = within(row).getByRole('button', { name: '추가' });
    button.focus();
    await user.keyboard('{Enter}');
    expect(button.textContent).toBe('빌드 중…');
    expect(blocked(button)).toBe(true);
    // Never natively disabled: that would drop focus to body.
    expect(button).toHaveProperty('disabled', false);
    expect(document.activeElement).toBe(button);

    await user.keyboard('{Enter}');
    await user.click(button);
    expect(posts).toBe(1);

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('pack-add-panel')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '팩 추가' }));
  });

  it('a build request with no answer in 30 s: the 응답 없음 alert and 추가 again', async () => {
    vi.useFakeTimers();
    try {
      renderPalette(() => new Promise(() => {}));
      fireEvent.click(screen.getByRole('button', { name: '팩 추가' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const row = screen.getByTestId('pack-add-row');
      fireEvent.click(within(row).getByRole('button', { name: '추가' }));
      expect(within(row).getByRole('button', { name: '빌드 중…' })).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_999);
      });
      expect(within(row).queryByRole('alert')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(within(row).getByRole('alert').textContent).toBe(
        '팩 빌드 요청이 실패했습니다(응답 없음)',
      );
      expect(blocked(within(row).getByRole('button', { name: '추가' }))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('503 PACK_BUILDS_DISABLED: the alert at the top of the panel', async () => {
    const user = userEvent.setup();
    renderPalette(async () => answer(503, { error: 'PACK_BUILDS_DISABLED' }));
    const row = await openPanel(user);
    await user.click(within(row).getByRole('button', { name: '추가' }));
    const alert = await screen.findByTestId('pack-builds-disabled');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toBe(BUILDS_DISABLED_TEXT);
    expect(within(row).queryByRole('alert')).toBeNull();
  });

  it('a list that cannot be loaded: an alert and 다시 시도; an empty list says so', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderPalette(() => new Promise(() => {}), {
      list: async () =>
        fail ? Promise.reject(new TypeError('offline')) : answer(200, { adapters: [] }),
    });
    await user.click(screen.getByRole('button', { name: '팩 추가' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('팩 목록을 불러오지 못했습니다(네트워크 오류)');

    fail = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('추가할 수 있는 팩이 없습니다.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
