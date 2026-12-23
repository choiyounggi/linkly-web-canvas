import type { ChangeSet, Op } from '@linkly/ir';
import { act, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChangeSetRequestError,
  createPersistence,
  type FetchLike,
  type Persistence,
  type PersistenceState,
} from '../persistence';
import { staticPaletteSource } from '../palette/paletteSource';
import { createEditorStore, EditorStoreProvider } from '../store';
import { smallDocument } from '../store/testDocument';
import { ChangeSets, CHANGE_SETS_RELOAD_MS, impactText, SAVE_NOT_DONE } from './ChangeSets';
import { timeText } from './changeSetTime';
import { LeftPanel } from './LeftPanel';

const PROJECT = '3f1c2a4e-8b7d-4c1e-9a2b-1234567890ab';

const changeSet = (patch: Partial<ChangeSet> & { id: string }): ChangeSet => ({
  name: '스타일',
  kind: 'edit',
  firstSeq: Number(patch.id),
  lastSeq: Number(patch.id),
  opCount: 1,
  startedAt: 0,
  endedAt: 0,
  closed: true,
  impact: { nodes: [], components: [], tokens: [], packs: [] },
  ...patch,
});

const SETS: ChangeSet[] = [
  changeSet({
    id: '5',
    name: '스타일 외 1개',
    opCount: 2,
    closed: false,
    impact: { nodes: ['a', 'b', 'c'], components: [], tokens: [], packs: [] },
  }),
  changeSet({
    id: '4',
    name: '토큰 수정',
    kind: 'structural',
    impact: {
      nodes: [],
      components: ['card'],
      tokens: ['color.primary'],
      packs: ['@mui/material'],
    },
  }),
];

/** A persistence whose change set answers the test queues. */
function fakePersistence(initial: Partial<PersistenceState> = {}) {
  let state: PersistenceState = {
    phase: 'ready',
    status: 'saved',
    projectId: PROJECT,
    notice: null,
    serverVersion: 3,
    ...initial,
  };
  const listeners = new Set<() => void>();
  /** Answers to the next reads, in order; a promise answers when the test settles it. */
  const lists: (ChangeSet[] | Error | Promise<ChangeSet[]>)[] = [];
  const listChangeSets = vi.fn(async () => {
    const next = lists.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
  const closeChangeSet = vi.fn(async (): Promise<number | null> => 5);
  const flush = vi.fn(async () => true);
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
    flush,
    listChangeSets,
    closeChangeSet,
    listOps: vi.fn(async () => ({ headSeq: state.serverVersion, entries: [] })),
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
  return { persistence, lists, listChangeSets, closeChangeSet, flush, set };
}

/** A promise and the function that settles it. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Renders inside an editor store of its own, unless `options` names another wrapper. */
const render = (ui: ReactNode, options?: { wrapper: typeof EditorStoreProvider }) =>
  renderBare(ui, { wrapper: EditorStoreProvider, ...options });

const closeButton = () => screen.getByRole('button', { name: '묶음 닫기' });
const rows = () => screen.queryAllByTestId('changeset-row');

afterEach(() => {
  vi.useRealTimers();
});

describe('ChangeSets', () => {
  it('lists the sets newest first with op count, impact and badges; the open one can be closed', async () => {
    const fake = fakePersistence();
    fake.lists.push(SETS);
    render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list', { name: '변경 묶음 목록' });

    const time = timeText(0);
    expect(rows().map((row) => row.textContent)).toEqual([
      `스타일 외 1개진행 중${time} · op 2개 · 노드 3`,
      `토큰 수정구조${time} · op 1개 · 컴포넌트 1 · 토큰 1 · 팩 1`,
    ]);
    expect(rows().map((row) => [row.dataset['kind'], row.dataset['closed']])).toEqual([
      ['edit', 'false'],
      ['structural', 'true'],
    ]);
    expect(closeButton().getAttribute('aria-disabled')).toBe('false');
  });

  it('puts a date above the first set of each day, also a year apart', async () => {
    const at = (year: number, day: number, hour: number) =>
      new Date(year, 11, day, hour, 5).getTime();
    const starts = [at(2026, 22, 9), at(2026, 22, 0), at(2026, 21, 23), at(2025, 21, 23)];
    const fake = fakePersistence();
    fake.lists.push(
      starts.map((startedAt, i) => changeSet({ id: String(9 - i), name: `묶음${i}`, startedAt })),
    );
    render(<ChangeSets persistence={fake.persistence} visible />);
    const list = await screen.findByRole('list', { name: '변경 묶음 목록' });
    expect([...list.children].map((item) => item.textContent)).toEqual([
      '12월 22일',
      '묶음009:05 · op 1개',
      '묶음100:05 · op 1개',
      '12월 21일',
      '묶음223:05 · op 1개',
      '12월 21일',
      '묶음323:05 · op 1개',
    ]);
  });

  it('closes the open set, then reads the list again', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    fake.lists.push(SETS, [{ ...SETS[0]!, closed: true }, SETS[1]!]);
    render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list');

    await user.click(closeButton());

    expect(fake.closeChangeSet).toHaveBeenCalledTimes(1);
    expect(fake.listChangeSets).toHaveBeenCalledTimes(2);
    expect(await screen.findAllByTestId('changeset-row')).toHaveLength(2);
    expect(screen.queryByText('진행 중')).toBeNull();
    expect(closeButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps 묶음 닫기 disabled (and inert) when the newest set is closed or there are none', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    fake.lists.push([SETS[1]!]);
    const view = render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list');
    expect(closeButton().getAttribute('aria-disabled')).toBe('true');
    await user.click(closeButton());
    expect(fake.closeChangeSet).not.toHaveBeenCalled();
    view.unmount();

    const empty = fakePersistence();
    render(<ChangeSets persistence={empty.persistence} visible />);
    expect((await screen.findByTestId('changesets-empty')).textContent).toBe(
      '아직 변경 묶음이 없습니다',
    );
    expect(closeButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('shows a read failure as an alert with its status, and 다시 시도 reads again', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    fake.lists.push(new ChangeSetRequestError('500'), SETS);
    render(<ChangeSets persistence={fake.persistence} visible />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('변경 묶음을 불러오지 못했습니다(500)')).toBeTruthy();
    expect(rows()).toHaveLength(0);

    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findAllByTestId('changeset-row')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a close failure as an alert and still reads the list again', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    fake.lists.push(SETS, SETS);
    fake.closeChangeSet.mockRejectedValueOnce(new ChangeSetRequestError('네트워크 오류'));
    render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list');
    await user.click(closeButton());
    expect((await screen.findByTestId('changesets-close-error')).textContent).toBe(
      '묶음을 닫지 못했습니다(네트워크 오류)',
    );
    expect(fake.listChangeSets).toHaveBeenCalledTimes(2);
  });

  it('reads again 1 s after a save while shown, and not while hidden', async () => {
    vi.useFakeTimers();
    const fake = fakePersistence();
    const view = render(<ChangeSets persistence={fake.persistence} visible />);
    await act(async () => {});
    expect(fake.listChangeSets).toHaveBeenCalledTimes(1);

    fake.set({ serverVersion: 4 });
    fake.set({ serverVersion: 5 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANGE_SETS_RELOAD_MS - 1);
    });
    expect(fake.listChangeSets).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fake.listChangeSets).toHaveBeenCalledTimes(2);

    view.rerender(<ChangeSets persistence={fake.persistence} visible={false} />);
    fake.set({ serverVersion: 6 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANGE_SETS_RELOAD_MS * 3);
    });
    expect(fake.listChangeSets).toHaveBeenCalledTimes(2);

    // Shown again: one read right away.
    view.rerender(<ChangeSets persistence={fake.persistence} visible />);
    await act(async () => {});
    expect(fake.listChangeSets).toHaveBeenCalledTimes(3);
  });

  it('keeps the newer read when an older one answers after it', async () => {
    vi.useFakeTimers();
    const fake = fakePersistence();
    const first = deferred<ChangeSet[]>();
    fake.lists.push(first.promise, SETS);
    render(<ChangeSets persistence={fake.persistence} visible />);
    await act(async () => {});

    // A save starts a second read, which answers while the first is still out.
    fake.set({ serverVersion: 4 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANGE_SETS_RELOAD_MS);
    });
    expect(fake.listChangeSets).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(2);

    await act(async () => {
      first.resolve([changeSet({ id: '1', name: '옛 목록' })]);
    });
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText('옛 목록')).toBeNull();
  });

  it('shows 저장 중… while unsaved edits go out, and closes only once they are saved', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    const saved = deferred<boolean>();
    fake.flush.mockReturnValueOnce(saved.promise);
    fake.lists.push(SETS, SETS);
    render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list');

    await user.click(closeButton());
    const waiting = screen.getByRole('button', { name: '저장 중…' });
    expect(waiting.getAttribute('aria-disabled')).toBe('true');
    expect(fake.closeChangeSet).not.toHaveBeenCalled();

    await act(async () => {
      saved.resolve(true);
    });
    expect(fake.closeChangeSet).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: '묶음 닫기' })).toBeTruthy();
  });

  it('sends no close and says so when the unsaved edits could not be saved', async () => {
    const user = userEvent.setup();
    const fake = fakePersistence();
    fake.flush.mockResolvedValueOnce(false);
    fake.lists.push(SETS);
    render(<ChangeSets persistence={fake.persistence} visible />);
    await screen.findByRole('list');

    await user.click(closeButton());

    expect((await screen.findByRole('alert')).textContent).toBe(SAVE_NOT_DONE);
    expect(fake.closeChangeSet).not.toHaveBeenCalled();
    expect(closeButton().getAttribute('aria-disabled')).toBe('false');
  });
});

describe('묶음 닫기 with the real persistence', () => {
  const setText = (text: string): Op => ({ t: 'setText', id: 'label', text });

  /** Persistence on a fake server that records requests; `opsReply` answers ops POSTs. */
  async function realSetup(opsReply: () => Promise<{ status: number; body: unknown }>) {
    const requests: string[] = [];
    let version = 7;
    const fetch: FetchLike = async (url, init) => {
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${url}`);
      let reply: { status: number; body: unknown };
      if (url.endsWith('/ops')) {
        reply = await opsReply();
        if (reply.status === 200) {
          version += (JSON.parse(String(init?.body)) as { ops: unknown[] }).ops.length;
          reply = { status: 200, body: { version } };
        }
      } else if (url.endsWith('/changesets/close')) {
        reply = { status: 200, body: { closedAfter: version } };
      } else if (url.endsWith('/changesets')) {
        reply = { status: 200, body: { changeSets: [SETS[0]] } };
      } else {
        reply = {
          status: 200,
          body: { id: PROJECT, name: 'p', version, document: smallDocument() },
        };
      }
      return {
        ok: reply.status < 300,
        status: reply.status,
        json: async () => reply.body,
      };
    };
    const store = createEditorStore();
    const persistence = createPersistence({
      store,
      fetch,
      baseUrl: '/api',
      url: { get: () => `http://localhost/?project=${PROJECT}`, replace: () => {} },
    });
    await persistence.start();
    render(<ChangeSets persistence={persistence} visible />);
    await screen.findByRole('list');
    return { store, persistence, requests };
  }

  it('sends the unsaved edit first: ops POST, then close POST, before the 1 s debounce', async () => {
    const user = userEvent.setup();
    const { store, persistence, requests } = await realSetup(async () => ({
      status: 200,
      body: null,
    }));
    store.getState().dispatch(setText('just now'));
    await user.click(closeButton());
    await waitFor(() => expect(requests.some((r) => r.endsWith('/close'))).toBe(true));

    expect(requests.filter((r) => r.startsWith('POST'))).toEqual([
      `POST /api/projects/${PROJECT}/ops`,
      `POST /api/projects/${PROJECT}/changesets/close`,
    ]);
    expect(persistence.hasUnsavedChanges()).toBe(false);
    persistence.dispose();
  });

  it('sends no close when the save fails, and shows why', async () => {
    const user = userEvent.setup();
    const { store, persistence, requests } = await realSetup(async () => ({
      status: 500,
      body: { error: 'INTERNAL_ERROR' },
    }));
    store.getState().dispatch(setText('just now'));
    await user.click(closeButton());

    expect((await screen.findByRole('alert')).textContent).toBe(SAVE_NOT_DONE);
    expect(requests.filter((r) => r.endsWith('/close'))).toEqual([]);
    expect(requests.filter((r) => r.endsWith('/ops'))).toHaveLength(1);
    persistence.dispose();
  });
});

describe('impactText', () => {
  it('names only the kinds a set touched, and nothing for none', () => {
    expect(impactText(SETS[1]!.impact)).toBe('컴포넌트 1 · 토큰 1 · 팩 1');
    expect(impactText({ nodes: [], components: [], tokens: [], packs: [] })).toBe('');
  });
});

describe('기록 tab', () => {
  const openHistory = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: '기록' }));
  };

  it('shows the change sets (and not the old notice) for a server project', async () => {
    const fake = fakePersistence();
    fake.lists.push(SETS);
    render(<LeftPanel paletteSource={staticPaletteSource} persistence={fake.persistence} />, {
      wrapper: EditorStoreProvider,
    });
    expect(fake.listChangeSets).not.toHaveBeenCalled();
    await openHistory();
    expect(await screen.findAllByTestId('changeset-row')).toHaveLength(2);
    expect(screen.queryByTestId('history-empty')).toBeNull();
  });

  it('keeps the old notice and hides the section without a project', async () => {
    const fake = fakePersistence({ projectId: null, phase: 'loading' });
    render(<LeftPanel paletteSource={staticPaletteSource} persistence={fake.persistence} />, {
      wrapper: EditorStoreProvider,
    });
    await openHistory();
    expect(screen.getByTestId('history-empty')).toBeTruthy();
    expect(screen.queryByTestId('changesets')).toBeNull();
    expect(fake.listChangeSets).not.toHaveBeenCalled();
  });
});
