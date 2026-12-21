import type { ChangeSet } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeSetRequestError, type Persistence, type PersistenceState } from '../persistence';
import { staticPaletteSource } from '../palette/paletteSource';
import { EditorStoreProvider } from '../store';
import { ChangeSets, CHANGE_SETS_RELOAD_MS, impactText } from './ChangeSets';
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
  const lists: (ChangeSet[] | Error)[] = [];
  const listChangeSets = vi.fn(async () => {
    const next = lists.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
  const closeChangeSet = vi.fn(async (): Promise<number | null> => 5);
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
    listChangeSets,
    closeChangeSet,
    dispose: () => {},
  };
  const set = (patch: Partial<PersistenceState>) =>
    act(() => {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    });
  return { persistence, lists, listChangeSets, closeChangeSet, set };
}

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

    expect(rows().map((row) => row.textContent)).toEqual([
      '스타일 외 1개진행 중op 2개 · 노드 3',
      '토큰 수정구조op 1개 · 컴포넌트 1 · 토큰 1 · 팩 1',
    ]);
    expect(rows().map((row) => [row.dataset['kind'], row.dataset['closed']])).toEqual([
      ['edit', 'false'],
      ['structural', 'true'],
    ]);
    expect(closeButton().getAttribute('aria-disabled')).toBe('false');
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
