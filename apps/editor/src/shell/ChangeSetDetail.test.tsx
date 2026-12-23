// The 기록 tab from a row to the revert, on the real store and persistence with
// a server in memory (testHistoryServer); only the code generator is a stand-in.
import type { Op } from '@linkly/ir';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import type { CodegenClient } from '../codeview/codegenClient';
import type { CodeFile } from '../codeview/protocol';
import { EditorStoreProvider } from '../store';
import { frame, smallDocument, text } from '../store/testDocument';
import { ChangeSets } from './ChangeSets';
import { DETAIL_RELOAD_MS } from './ChangeSetDetail';
import {
  CHANGED_ELSEWHERE,
  loadChangeSet,
  NOTHING_REVERTED,
  revertChangeSet,
} from './changeSetHistory';
import { dayText, timeText } from './changeSetTime';
import { EditingAllowedContext, VIEWING_BLOCKED } from './editingAllowed';
import { historyProject } from './testHistoryServer';

const style = (id: string, patch: Record<string, number>): Op => ({ t: 'setStyle', id, patch });

/** Generates one file per node: its style as JSON. */
const codegenClient: CodegenClient = {
  generate: async (doc) => ({
    id: 1,
    ok: true,
    files: Object.values(doc.nodes).map((node): CodeFile => ({
      path: `${node.id}.json`,
      content: `${JSON.stringify(node.style)}\n`,
      kind: 'generated',
    })),
    views: {},
  }),
  zip: () => Promise.reject(new Error('unused')),
};

type Edit = [label: string, ...ops: Op[]];

/** A project with one closed set per edit, and the 기록 tab on it. `dispatch` counts from here on. */
async function setup(edits: Edit[], { allowed = true, closed = true } = {}) {
  const project = await historyProject();
  for (const [label, ...ops] of edits) {
    await project.edit(label, ...ops);
    if (closed) await project.persistence.closeChangeSet();
  }
  const dispatch = vi.fn(project.store.getState().dispatch);
  project.store.setState({ dispatch });
  const user = userEvent.setup();
  render(
    <EditingAllowedContext value={allowed}>
      <EditorStoreProvider store={project.store}>
        <ChangeSets persistence={project.persistence} visible codegenClient={codegenClient} />
      </EditorStoreProvider>
    </EditingAllowedContext>,
  );
  await screen.findAllByTestId('changeset-row');
  const open = async (name: string) => {
    await user.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
    return screen.getByTestId('changeset-detail');
  };
  const styleOf = (id: string) => project.store.getState().doc.nodes[id]?.style;
  return { ...project, dispatch, user, open, styleOf };
}

const revertButton = () => screen.getByRole('button', { name: '이 묶음 되돌리기' });
const ready = () =>
  waitFor(() => expect(revertButton().getAttribute('aria-disabled')).toBe('false'));
const names = () =>
  screen.getAllByTestId('changeset-row').map((row) => row.querySelector('[title]')?.textContent);

beforeEach(() => {
  canvasStore.setState(initialCanvasState());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('묶음 상세', () => {
  it('shows the set in place of the list: name, times, kind, ops, impact by name, code diff', async () => {
    const { open, user, server, persistence } = await setup([
      ['크기', style('label', { width: 100 }), style('b', { width: 5 })],
      ['지움', { t: 'remove', id: 'b' }],
    ]);
    let answer = () => {};
    const { listOps } = persistence;
    vi.spyOn(persistence, 'listOps').mockImplementationOnce(async (from) => {
      await new Promise<void>((done) => {
        answer = done;
      });
      return listOps(from);
    });
    const detail = await open('크기');
    expect(screen.queryByTestId('changeset-row')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '← 목록' }));
    expect(within(detail).getByTestId('changeset-detail-loading').textContent).toBe('불러오는 중…');
    expect(revertButton().getAttribute('aria-disabled')).toBe('true');

    await act(async () => answer());
    const files = await within(detail).findAllByTestId('project-diff-file');
    expect(files.map((f) => f.dataset['path'])).toEqual(['b.json', 'label.json']);
    expect(within(detail).getByRole('heading', { name: '크기' })).toBeTruthy();
    const { now } = server.clock;
    expect(detail.textContent).toContain(`${dayText(now)} ${timeText(now)} ~ ${timeText(now)}`);
    expect(detail.textContent).toContain('편집 · op 2개');
    // b is gone from the document; its name comes from the documents around the set.
    expect(
      within(detail)
        .getAllByTestId('impact-target')
        .map((t) => t.textContent),
    ).toEqual(['노드 Hello', '노드 Stack (삭제됨)']);

    await user.click(screen.getByRole('button', { name: '← 목록' }));
    expect(names()).toEqual(['지움', '크기']);
    expect(document.activeElement?.textContent).toMatch(/^크기/);
  });

  it('shows why it cannot be read as an alert, keeps the revert off, and 다시 시도 reads again', async () => {
    const { open, user, server, dispatch } = await setup([['크기', style('a', { width: 100 })]]);
    server.failNext.set('GET /oplog', 500);
    await open('크기');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('묶음을 불러오지 못했습니다: 500');
    expect(revertButton().getAttribute('aria-disabled')).toBe('true');
    await user.click(revertButton());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();

    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findAllByTestId('project-diff-file')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when the project changed elsewhere', async () => {
    const { open, server } = await setup([['크기', style('a', { width: 100 })]]);
    server.addElsewhere(style('b', { width: 1 }));
    await open('크기');
    expect((await screen.findByRole('alert')).textContent).toContain(CHANGED_ELSEWHERE);
  });

  it('reads the set again 1 s after a save: an open set grows', async () => {
    const { open, edit } = await setup([['크기', style('a', { width: 100 })]], { closed: false });
    await open('크기');
    await screen.findAllByTestId('project-diff-file');
    expect(screen.getByTestId('changeset-detail').textContent).toContain('op 1개');
    await act(() => edit('더', style('b', { width: 1 })));
    await waitFor(
      () => expect(screen.getByTestId('changeset-detail').textContent).toContain('op 2개'),
      { timeout: DETAIL_RELOAD_MS + 1000 },
    );
  });
});

describe('이 묶음 되돌리기', () => {
  it('asks first, then undoes only the middle set with one labelled dispatch', async () => {
    const { open, user, dispatch, styleOf, store } = await setup([
      ['하나', style('a', { width: 1 })],
      ['둘', style('b', { width: 2 }), style('b', { opacity: 0.5 })],
      ['셋', style('label', { width: 3 })],
    ]);
    await open('둘');
    await ready();
    await user.click(revertButton());
    const dialog = await screen.findByRole('dialog', { name: '묶음 되돌리기' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByText('이 묶음의 변경 2개를 되돌립니다')).toBeTruthy();
    expect(within(dialog).queryByTestId('revert-conflict')).toBeNull();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['취소', '되돌리기']);
    expect(document.activeElement?.textContent).toBe('취소');
    expect(dispatch).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: '되돌리기' }));
    await waitFor(() => expect(names()).toEqual(['되돌리기: 둘', '셋', '둘', '하나']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[1]).toEqual({ label: '되돌리기: 둘' });
    expect([styleOf('a'), styleOf('b'), styleOf('label')]).toEqual([
      { width: 1 },
      {},
      { width: 3 },
    ]);
    // Closed: the next edit starts another set.
    expect(screen.queryByText('진행 중')).toBeNull();

    act(() => void store.getState().undo());
    expect(styleOf('b')).toEqual({ width: 2, opacity: 0.5 });
  });

  it('undoes the first set', async () => {
    const { open, user, styleOf } = await setup([
      ['하나', style('a', { width: 1 })],
      ['둘', style('b', { width: 2 })],
    ]);
    await open('하나');
    await ready();
    await user.click(revertButton());
    await user.click(await screen.findByRole('button', { name: '되돌리기' }));
    await waitFor(() => expect(names()[0]).toBe('되돌리기: 하나'));
    expect([styleOf('a'), styleOf('b')]).toEqual([{}, { width: 2 }]);
  });

  it('lists what a later set also changed, and applies only on 그래도 되돌리기', async () => {
    const { open, user, dispatch, styleOf } = await setup([
      ['하나', style('label', { width: 1 }), style('b', { width: 1 })],
      ['둘', style('label', { width: 2 })],
      ['셋', style('a', { width: 3 })],
    ]);
    await open('하나');
    await ready();
    await user.click(revertButton());
    const conflicts = await screen.findAllByTestId('revert-conflict');
    expect(conflicts.map((c) => c.textContent)).toEqual(['둘노드 Hello']);
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();

    // 취소, and Escape: nothing happens, focus is back on the button.
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(revertButton());
    await user.click(revertButton());
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(styleOf('label')).toEqual({ width: 2 });

    await user.click(revertButton());
    await user.click(await screen.findByRole('button', { name: '그래도 되돌리기' }));
    await waitFor(() => expect(names()[0]).toBe('되돌리기: 하나'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(styleOf('label')).toEqual({});
  });

  it('shows 되돌리는 중… with both buttons off while it runs, and ignores more presses', async () => {
    const { open, user, persistence, dispatch } = await setup([['하나', style('a', { width: 1 })]]);
    await open('하나');
    await ready();
    await user.click(revertButton());
    const confirm = await screen.findByRole('button', { name: '되돌리기' });
    let release = () => {};
    const { closeChangeSet } = persistence;
    vi.spyOn(persistence, 'closeChangeSet').mockImplementationOnce(async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return closeChangeSet();
    });
    await user.click(confirm);
    expect(confirm.textContent).toBe('되돌리는 중…');
    const cancel = screen.getByRole('button', { name: '취소' });
    expect([confirm, cancel].map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    await user.click(confirm);
    await user.click(cancel);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();

    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('lists the nodes that would go with it, and applies only on 그래도 되돌리기', async () => {
    const { open, user, dispatch, store } = await setup([
      ['프레임', { t: 'insert', parent: 'root', index: 0, nodes: [frame('f')] }],
      ['자식', { t: 'insert', parent: 'f', index: 0, nodes: [text('kid', '새 글자')] }],
    ]);
    await open('프레임');
    await ready();
    await user.click(revertButton());
    const removed = await screen.findByTestId('revert-also-removed');
    expect(removed.textContent).toBe('함께 지워지는 노드 1개노드 새 글자');
    expect(screen.queryByTestId('revert-conflict')).toBeNull();
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().doc.nodes['kid']).toBeDefined();

    await user.click(screen.getByRole('button', { name: '그래도 되돌리기' }));
    await waitFor(() => expect(names()[0]).toBe('되돌리기: 프레임'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(store.getState().doc.nodes['kid']).toBeUndefined();
  });

  it('has no such list when only the set’s own nodes go', async () => {
    const { open, user } = await setup([
      ['프레임', { t: 'insert', parent: 'root', index: 0, nodes: [frame('f')] }],
    ]);
    await open('프레임');
    await ready();
    await user.click(revertButton());
    expect(await screen.findByRole('button', { name: '되돌리기' })).toBeTruthy();
    expect(screen.queryByTestId('revert-also-removed')).toBeNull();
  });

  it('shows an alert in place of the dialog when an inverse no longer applies', async () => {
    const { open, user, store, dispatch } = await setup([
      ['하나', style('b', { width: 1 })],
      ['지움', { t: 'remove', id: 'b' }],
    ]);
    const { doc } = store.getState();
    await open('하나');
    await ready();
    await user.click(revertButton());
    expect((await screen.findByRole('alert')).textContent).toBe(
      '되돌릴 수 없습니다: 고칠 노드가 지워지고 없습니다',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().doc).toBe(doc);
    expect(document.activeElement).toBe(revertButton());
  });

  it('closes the dialog and shows an alert when the revert fails after the confirmation', async () => {
    const { open, user, server, dispatch } = await setup([['하나', style('b', { width: 1 })]]);
    await open('하나');
    await ready();
    await user.click(revertButton());
    const confirm = await screen.findByRole('button', { name: '되돌리기' });
    server.failNext.set('POST /changesets/close', 500);
    await user.click(confirm);
    expect((await screen.findByRole('alert')).textContent).toBe(
      '되돌릴 수 없습니다: 진행 중인 묶음을 닫지 못했습니다(500)',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revertButton());
  });

  it('goes off when reading the set again fails after a good read', async () => {
    const { open, server, edit } = await setup([['하나', style('b', { width: 1 })]]);
    await open('하나');
    await ready();
    server.failNext.set('GET /oplog', 500);
    await act(() => edit('더', style('a', { width: 1 })));
    await screen.findByTestId('changeset-detail-error', {}, { timeout: DETAIL_RELOAD_MS + 1000 });
    expect(revertButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('says so when there was nothing left to undo', async () => {
    const { open, user } = await setup([
      ['하나', style('b', { width: 1 })],
      ['지움', style('b', { width: null as unknown as number })],
    ]);
    await open('하나');
    await ready();
    await user.click(revertButton());
    await user.click(await screen.findByRole('button', { name: '그래도 되돌리기' }));
    expect((await screen.findByTestId('revert-note')).textContent).toBe(NOTHING_REVERTED);
    expect(names()).toEqual(['지움', '하나']);
  });

  it('is off with 묶음 닫기 while a past version is shown; the set still compares the edited document', async () => {
    const { open, user, store, server, persistence } = await setup(
      [['하나', style('b', { width: 1 })]],
      { closed: false },
    );
    const old = { ...smallDocument(), nodes: { root: frame('root') } };
    act(() => void store.getState().enterVersion({ id: 'v', name: 'v1', seq: 0 }, old));
    server.requests.length = 0;
    const close = screen.getByRole('button', { name: '묶음 닫기' });
    expect(close.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('changesets-blocked').textContent).toBe(VIEWING_BLOCKED);
    await user.click(close);
    expect(server.requests).toEqual([]);

    const detail = await open('하나');
    const files = await within(detail).findAllByTestId('project-diff-file');
    expect(files.map((f) => f.dataset['path'])).toEqual(['b.json']);
    expect(within(detail).getByTestId('impact-target').textContent).toBe('노드 Stack');
    expect(revertButton().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('revert-blocked').textContent).toBe(VIEWING_BLOCKED);
    await user.click(revertButton());
    expect(screen.queryByRole('dialog')).toBeNull();

    // Called anyway: refused before it closes a set.
    const found = await loadChangeSet(persistence, store, 1);
    if (!found.ok) throw new Error(found.reason);
    expect(await revertChangeSet(persistence, store, found.loaded)).toEqual({
      ok: false,
      reason: VIEWING_BLOCKED,
    });
    expect(server.closes).toEqual([]);

    act(() => void store.getState().exitVersion());
    await ready();
    expect(screen.queryByTestId('revert-blocked')).toBeNull();
  });

  it('asks nothing when a version was opened while the set was read again', async () => {
    const { open, user, store, persistence, dispatch } = await setup([
      ['하나', style('b', { width: 1 })],
    ]);
    await open('하나');
    await ready();
    let answer = () => {};
    const { listOps } = persistence;
    const reading = vi.spyOn(persistence, 'listOps').mockImplementationOnce(async (from) => {
      await new Promise<void>((done) => {
        answer = done;
      });
      return listOps(from);
    });
    await user.click(revertButton());
    await waitFor(() => expect(reading).toHaveBeenCalled());
    // The version has the same nodes, so the revert would apply to it too.
    const { doc } = store.getState();
    act(() => void store.getState().enterVersion({ id: 'v', name: 'v1', seq: 1 }, { ...doc }));
    await act(async () => answer());
    act(() => void store.getState().exitVersion());
    // Off while it is read: on again shows that the reading is over.
    await ready();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('stays off while the project cannot be edited', async () => {
    const { open, user } = await setup([['하나', style('b', { width: 1 })]], { allowed: false });
    await open('하나');
    await screen.findAllByTestId('project-diff-file');
    expect(revertButton().getAttribute('aria-disabled')).toBe('true');
    await user.click(revertButton());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
