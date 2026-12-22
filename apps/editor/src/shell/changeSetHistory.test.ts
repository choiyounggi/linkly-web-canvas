import {
  applyOps,
  createEmptyDocument,
  type CanvasDocument,
  type ChangeImpact,
  type ChangeSet,
  type Op,
} from '@linkly/ir';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BATCH_OPS, type OpLogRow } from '../persistence';
import { frame, smallDocument, text } from '../store/testDocument';
import {
  CHANGED_ELSEWHERE,
  CHANGED_MEANWHILE,
  changeSetDocs,
  EDIT_IN_PROGRESS,
  findConflicts,
  HISTORY_NOT_SAVED,
  impactTargets,
  LOAD_TRIES,
  loadChangeSet,
  NOTHING_REVERTED,
  REVERT_NOT_CLOSED,
  REVERT_NOT_SAVED,
  revertChangeSet,
  revertOps,
  tryRevert,
  type LoadedChangeSet,
} from './changeSetHistory';
import { historyProject } from './testHistoryServer';

const width = (id: string, value: number): Op => ({
  t: 'setStyle',
  id,
  patch: { width: value },
});
const opacity = (id: string, value: number): Op => ({
  t: 'setStyle',
  id,
  patch: { opacity: value },
});
const token = (name: string, value: string): Op => ({
  t: 'setToken',
  name,
  value: { type: 'string', value },
});
const insertText = (id: string, index = 0): Op => ({
  t: 'insert',
  parent: 'root',
  index,
  nodes: [text(id, id)],
});

/** `ops` applied one by one to `start`: the log rows, and the document after each seq (docs[0] is `start`). */
function logOf(start: CanvasDocument, ops: readonly Op[]) {
  const docs = [start];
  const rows: OpLogRow[] = ops.map((op, i) => {
    const { doc, inverses } = applyOps(docs[i]!, [op]);
    docs.push(doc);
    return { seq: i + 1, op, inverse: inverses[0]! };
  });
  return { docs, rows, head: docs.at(-1)! };
}

const impactOf = (patch: Partial<ChangeImpact>): ChangeImpact => ({
  nodes: [],
  components: [],
  tokens: [],
  packs: [],
  ...patch,
});
const setOf = (firstSeq: number, lastSeq: number, impact: Partial<ChangeImpact>): ChangeSet => ({
  id: String(firstSeq),
  name: `묶음 ${firstSeq}`,
  kind: 'edit',
  firstSeq,
  lastSeq,
  opCount: lastSeq - firstSeq + 1,
  startedAt: 0,
  endedAt: 0,
  closed: true,
  impact: impactOf(impact),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('changeSetDocs', () => {
  // The two edits of seq 3–4 only undo in reverse order: the width goes to a node seq 3 adds.
  const ops = [
    width('a', 100),
    opacity('a', 0.5),
    insertText('new'),
    width('new', 40),
    width('a', 200),
    { t: 'remove', id: 'b' } as Op,
  ];

  it('gives the documents around a middle set, equal to applying the ops up to there', () => {
    const { docs, rows, head } = logOf(smallDocument(), ops);
    const found = changeSetDocs(
      head,
      rows.filter((row) => row.seq >= 3),
      { firstSeq: 3, lastSeq: 4 },
    );
    expect(found).toEqual({ ok: true, before: docs[2], after: docs[4] });
  });

  it('gives the starting document before the first set, and the current one after the last', () => {
    const start = createEmptyDocument();
    const root = Object.values(start.pages)[0]!.root;
    const { docs, rows, head } = logOf(start, [width(root, 10), token('t', 'x'), width(root, 20)]);
    expect(changeSetDocs(head, rows, { firstSeq: 1, lastSeq: 1 })).toEqual({
      ok: true,
      before: start,
      after: docs[1],
    });
    expect(changeSetDocs(head, rows.slice(2), { firstSeq: 3, lastSeq: 3 })).toEqual({
      ok: true,
      before: docs[2],
      after: head,
    });
  });

  it('answers ok: false with a reason when an inverse does not apply', () => {
    const { rows, head } = logOf(smallDocument(), ops);
    const broken = rows.map((row) =>
      row.seq === 5 ? { ...row, inverse: width('missing', 1) } : row,
    );
    expect(changeSetDocs(head, broken, { firstSeq: 1, lastSeq: 1 })).toEqual({
      ok: false,
      reason: '고칠 노드가 지워지고 없습니다',
    });
  });

  it('changes nothing for a set with no rows', () => {
    const doc = smallDocument();
    expect(changeSetDocs(doc, [], { firstSeq: 1, lastSeq: 1 })).toEqual({
      ok: true,
      before: doc,
      after: doc,
    });
    expect(revertOps([], { firstSeq: 1, lastSeq: 1 })).toEqual([]);
  });
});

describe('findConflicts', () => {
  const target = setOf(3, 4, { nodes: ['a', 'b'], tokens: ['color.x'], packs: ['mui'] });

  it('finds nothing when later sets touch other things, or only earlier sets overlap', () => {
    const sets = [
      setOf(6, 6, { nodes: ['c'], tokens: ['color.y'] }),
      target,
      setOf(1, 2, { nodes: ['a'] }),
    ];
    expect(findConflicts(target, sets)).toEqual([]);
    expect(findConflicts(target, [])).toEqual([]);
  });

  it.each([
    ['nodes', { nodes: ['b', 'c'] }, { nodes: ['b'] }],
    ['tokens', { tokens: ['color.x'] }, { tokens: ['color.x'] }],
    ['packs', { packs: ['mui'] }, { packs: ['mui'] }],
  ] as const)('finds a later set that shares only %s', (_kind, later, shared) => {
    const other = setOf(5, 5, later as unknown as Partial<ChangeImpact>);
    expect(findConflicts(target, [other, target])).toEqual([
      { set: other, shared: impactOf(shared as unknown as Partial<ChangeImpact>) },
    ]);
  });

  it('finds a shared component, and never mixes kinds that have the same id', () => {
    const card = setOf(1, 1, { components: ['card'] });
    const later = setOf(2, 2, { components: ['card'] });
    expect(findConflicts(card, [later, card])).toEqual([
      { set: later, shared: impactOf({ components: ['card'] }) },
    ]);
    expect(findConflicts(card, [setOf(2, 2, { nodes: ['card'] })])).toEqual([]);
  });
});

describe('impactTargets', () => {
  it('names nodes by layer name and components by name; what is gone is marked', () => {
    const doc: CanvasDocument = {
      ...smallDocument(),
      components: { c1: { id: 'c1', name: 'Card', root: 'b', props: [] } },
      packs: { mui: { version: '1.0.0', adapter: '1.0.0', sha256: 'x' } },
    };
    const past = { ...doc, nodes: { ...doc.nodes, old: text('old', '옛 글자') } };
    const impact = impactOf({
      nodes: ['label', 'old', 'nowhere'],
      components: ['c1', 'c2'],
      tokens: ['color.gone'],
      packs: ['mui'],
    });
    expect(impactTargets(impact, doc, [past]).map((t) => [t.kind, t.name, t.missing])).toEqual([
      ['노드', 'Hello', false],
      ['노드', '옛 글자', true],
      ['노드', 'nowhere', true],
      ['컴포넌트', 'Card', false],
      ['컴포넌트', 'c2', true],
      ['토큰', 'color.gone', true],
      ['팩', 'mui', false],
    ]);
    expect(impactTargets(impactOf({}), doc)).toEqual([]);
  });
});

/** loadChangeSet that must succeed. */
async function mustLoad(
  project: Awaited<ReturnType<typeof historyProject>>,
  firstSeq: number,
): Promise<LoadedChangeSet> {
  const found = await loadChangeSet(project.persistence, project.store, firstSeq);
  if (!found.ok) throw new Error(found.reason);
  return found.loaded;
}

describe('loadChangeSet', () => {
  it('saves first, then reads the set, its documents and its conflicts', async () => {
    const project = await historyProject();
    const start = project.store.getState().doc;
    await project.edit('너비', width('a', 100));
    await project.persistence.closeChangeSet();
    // Not saved yet: the load has to send it before it reads.
    project.store.getState().dispatch(opacity('a', 0.5), { label: '투명도' });
    project.server.requests.length = 0;

    const loaded = await mustLoad(project, 1);
    expect(project.server.requests).toEqual(['POST /ops', 'GET /changesets', 'GET /oplog?from=1']);
    expect(loaded).toMatchObject({ version: 2, set: { name: '너비', lastSeq: 1 } });
    expect(loaded.before).toEqual(start);
    expect(loaded.after).toEqual(applyOps(start, [width('a', 100)]).doc);
    expect(loaded.conflicts.map((c) => [c.set.name, c.shared.nodes])).toEqual([['투명도', ['a']]]);
  });

  it('refuses when the project changed elsewhere, cannot be saved, or cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const project = await historyProject();
    await project.edit('너비', width('a', 100));
    const load = () => loadChangeSet(project.persistence, project.store, 1);

    project.server.failNext.set('GET /oplog', 500);
    expect(await load()).toEqual({ ok: false, reason: '500' });

    project.server.addElsewhere(width('b', 1));
    expect(await load()).toEqual({ ok: false, reason: CHANGED_ELSEWHERE });

    // The next save meets the other tab's op: a conflict, so nothing can be saved.
    project.store.getState().dispatch(width('a', 5));
    expect(await load()).toEqual({ ok: false, reason: HISTORY_NOT_SAVED });
  });

  it('leaves the steps of a drag in progress out of the documents', async () => {
    const project = await historyProject();
    await project.edit('너비', width('a', 100));
    const saved = project.store.getState().doc;
    project.store.getState().beginTransaction('끌기');
    project.store.getState().dispatch(width('a', 777));
    expect((await mustLoad(project, 1)).after).toEqual(saved);
  });

  it('reads again when the user’s own edit is saved in between', async () => {
    const project = await historyProject();
    await project.edit('너비', width('a', 100));
    const { listChangeSets } = project.persistence;
    vi.spyOn(project.persistence, 'listChangeSets').mockImplementationOnce(async () => {
      const sets = await listChangeSets();
      await project.edit('투명도', opacity('b', 0.5));
      return sets;
    });
    expect(await mustLoad(project, 1)).toMatchObject({ version: 2, set: { lastSeq: 2 } });
  });

  it(`gives up after ${LOAD_TRIES} reads when the versions never meet`, async () => {
    const project = await historyProject();
    await project.edit('너비', width('a', 100));
    // Always one more own edit on its way, and the log always one ahead.
    vi.spyOn(project.persistence, 'hasUnsavedChanges').mockReturnValue(true);
    const listOps = vi
      .spyOn(project.persistence, 'listOps')
      .mockResolvedValue({ headSeq: 2, entries: [] });
    expect(await loadChangeSet(project.persistence, project.store, 1)).toEqual({
      ok: false,
      reason: CHANGED_ELSEWHERE,
    });
    expect(listOps).toHaveBeenCalledTimes(LOAD_TRIES);
  });
});

describe('tryRevert', () => {
  const addFrame: Op = { t: 'insert', parent: 'root', index: 0, nodes: [frame('f')] };
  /** What undoing the first op after all of `ops` would do, and the document it was tried on. */
  const tried = (ops: Op[], nodes: string[]) => {
    const { rows, head } = logOf(smallDocument(), ops);
    const set = setOf(1, 1, { nodes });
    const copy = structuredClone(head);
    const result = tryRevert(head, { set, revert: revertOps(rows, set) });
    expect(head).toEqual(copy);
    return result;
  };

  it('names the nodes later sets put or moved into a frame the set added', () => {
    const into: Op = { t: 'insert', parent: 'f', index: 0, nodes: [text('kid', 'Kid')] };
    const move: Op = { t: 'move', id: 'a', parent: 'f', index: 0 };
    const result = tried([addFrame, into, move], ['f']);
    expect(result).toEqual({ ok: true, alsoRemoved: expect.any(Array) });
    expect(result.ok && [...result.alsoRemoved].sort()).toEqual(['a', 'a1', 'kid']);
  });

  it('names nothing when only the set’s own nodes go, or none do', () => {
    expect(tried([addFrame], ['f'])).toEqual({ ok: true, alsoRemoved: [] });
    expect(tried([width('a', 1)], ['a'])).toEqual({ ok: true, alsoRemoved: [] });
  });

  it('answers why when the revert does not apply', () => {
    expect(tried([width('b', 1), { t: 'remove', id: 'b' }], ['b'])).toEqual({
      ok: false,
      reason: '고칠 노드가 지워지고 없습니다',
    });
  });
});

describe('revertChangeSet', () => {
  /** Three closed sets: 1 the width of a, 2 `second`, 3 `third`. */
  async function threeSets(second: Op[], third: Op[]) {
    const project = await historyProject();
    const start = project.store.getState().doc;
    await project.edit('하나', width('a', 100));
    await project.persistence.closeChangeSet();
    await project.edit('둘', ...second);
    await project.persistence.closeChangeSet();
    await project.edit('셋', ...third);
    return { ...project, start };
  }

  it('undoes only the middle set, with one labelled dispatch, in a closed set of its own', async () => {
    const second = [insertText('new'), width('new', 40), opacity('b', 0.5)];
    const project = await threeSets(second, [width('label', 30)]);
    const { store, server, start } = project;
    const loaded = await mustLoad(project, 2);
    expect(loaded.conflicts).toEqual([]);
    const beforeRevert = store.getState().doc;
    const dispatch = vi.fn(store.getState().dispatch);
    store.setState({ dispatch });

    const result = await revertChangeSet(project.persistence, store, loaded);
    expect(result).toEqual({ ok: true, note: null });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[1]).toEqual({ label: '되돌리기: 둘' });
    expect(store.getState().doc).toEqual(
      applyOps(start, [width('a', 100), width('label', 30)]).doc,
    );

    // The third set was open: closed before the revert, and the revert's own set after it.
    expect(server.closes).toEqual([1, 4, 5, 8]);
    await project.edit('넷', opacity('a', 0.1));
    expect(await project.setNames()).toEqual(['넷', '되돌리기: 둘', '셋', '둘', '하나']);

    // One undo for the later edit, one for the whole revert.
    store.getState().undo();
    store.getState().undo();
    expect(store.getState().doc).toEqual(beforeRevert);
  });

  it('undoes the first set back to its starting values', async () => {
    const project = await threeSets([opacity('b', 0.5)], [width('label', 30)]);
    const loaded = await mustLoad(project, 1);
    expect(loaded.before).toEqual(project.start);
    expect(await revertChangeSet(project.persistence, project.store, loaded)).toMatchObject({
      ok: true,
    });
    expect(project.store.getState().doc.nodes['a']).toEqual(project.start.nodes['a']);
    expect(project.store.getState().doc.nodes['b']!.style).toEqual({ opacity: 0.5 });
  });

  it('leaves the document as it was when an inverse no longer applies', async () => {
    const project = await threeSets([width('b', 5)], [{ t: 'remove', id: 'b' }]);
    const loaded = await mustLoad(project, 2);
    expect(loaded.conflicts.map((c) => c.set.name)).toEqual(['셋']);
    const { doc, undoStack } = project.store.getState();
    expect(await revertChangeSet(project.persistence, project.store, loaded)).toEqual({
      ok: false,
      reason: '고칠 노드가 지워지고 없습니다',
    });
    expect(project.store.getState().doc).toBe(doc);
    expect(project.store.getState().undoStack).toBe(undoStack);
  });

  it('dispatches nothing when the open set cannot be closed, an edit is running or the document moved on', async () => {
    const project = await threeSets([opacity('b', 0.5)], [width('label', 30)]);
    const loaded = await mustLoad(project, 2);
    const { doc } = project.store.getState();
    const revert = () => revertChangeSet(project.persistence, project.store, loaded);

    project.server.failNext.set('POST /changesets/close', 500);
    expect(await revert()).toEqual({
      ok: false,
      reason: '진행 중인 묶음을 닫지 못했습니다(500)',
    });
    project.store.getState().beginTransaction('끌기');
    expect(await revert()).toEqual({ ok: false, reason: EDIT_IN_PROGRESS });
    project.store.getState().cancelTransaction();
    expect(project.store.getState().doc).toEqual(doc);

    await project.edit('넷', width('a', 1));
    expect(await revert()).toEqual({ ok: false, reason: CHANGED_MEANWHILE });
    expect(project.store.getState().doc.nodes['b']!.style).toEqual({ opacity: 0.5 });
  });

  /** Three sets, the second loaded, with the closes and dispatches counted from here on. */
  async function confirmed() {
    const project = await threeSets([opacity('b', 0.5)], [width('label', 30)]);
    const loaded = await mustLoad(project, 2);
    const dispatch = vi.fn(project.store.getState().dispatch);
    project.store.setState({ dispatch });
    const close = vi.spyOn(project.persistence, 'closeChangeSet');
    const revert = () => revertChangeSet(project.persistence, project.store, loaded);
    return { ...project, dispatch, close, revert };
  }

  it('closes and dispatches nothing when the unsaved edits cannot be saved', async () => {
    const { persistence, dispatch, close, revert } = await confirmed();
    vi.spyOn(persistence, 'flush').mockResolvedValue(false);
    expect(await revert()).toEqual({ ok: false, reason: HISTORY_NOT_SAVED });
    expect(close).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('leaves the open set open when an edit is in progress', async () => {
    const { store, server, dispatch, close, revert } = await confirmed();
    const closes = [...server.closes];
    store.getState().beginTransaction('끌기');
    expect(await revert()).toEqual({ ok: false, reason: EDIT_IN_PROGRESS });
    expect(close).not.toHaveBeenCalled();
    expect(server.closes).toEqual(closes);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['not saved yet', false],
    ['already saved', true],
  ])('dispatches nothing when an edit comes in during the close (%s)', async (_label, saved) => {
    const { persistence, store, dispatch, close, revert } = await confirmed();
    // Around the counted dispatch, which must stay at 0.
    const edit = store.getInitialState().dispatch;
    close.mockImplementationOnce(async () => {
      edit(width('a', 7), { label: '끼어든 편집' });
      if (saved) await persistence.flush();
      return null;
    });
    expect(await revert()).toEqual({ ok: false, reason: CHANGED_MEANWHILE });
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().doc.nodes['a']!.style).toEqual({ width: 7 });
    expect(store.getState().doc.nodes['b']!.style).toEqual({ opacity: 0.5 });
  });

  it('dispatches nothing when a drag starts during the close', async () => {
    const { store, dispatch, close, revert } = await confirmed();
    close.mockImplementationOnce(async () => {
      store.getState().beginTransaction('끌기');
      return null;
    });
    expect(await revert()).toEqual({ ok: false, reason: EDIT_IN_PROGRESS });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('says so when the revert is done but not saved, not closed, or changed nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const project = await threeSets([opacity('b', 0.5)], [width('label', 30)]);
    const { persistence, store, server } = project;
    const loaded = await mustLoad(project, 2);
    // The close before the revert works; the one after it does not.
    const { closeChangeSet } = persistence;
    vi.spyOn(persistence, 'closeChangeSet').mockImplementationOnce(async () => {
      const closed = await closeChangeSet();
      server.failNext.set('POST /changesets/close', 500);
      return closed;
    });
    expect(await revertChangeSet(persistence, store, loaded)).toEqual({
      ok: true,
      note: REVERT_NOT_CLOSED,
    });
    expect(store.getState().doc.nodes['b']!.style).toEqual({});

    const again = await mustLoad(project, 2);
    expect(await revertChangeSet(persistence, store, again)).toEqual({
      ok: true,
      note: NOTHING_REVERTED,
    });

    const first = await mustLoad(project, 1);
    server.failNext.set('POST /ops', 400);
    expect(await revertChangeSet(persistence, store, first)).toEqual({
      ok: true,
      note: REVERT_NOT_SAVED,
    });
    persistence.dispose();
  });

  it(`sends a revert of more than ${MAX_BATCH_OPS} ops in several batches, still one set and one undo`, async () => {
    const project = await historyProject();
    const { store, server, persistence } = project;
    const start = store.getState().doc;
    const count = MAX_BATCH_OPS + 100;
    await project.edit('많이', ...Array.from({ length: count }, (_, i) => width('a', i + 1)));
    const loaded = await mustLoad(project, 1);
    expect(loaded.revert).toHaveLength(count);
    server.requests.length = 0;

    expect(await revertChangeSet(persistence, store, loaded)).toEqual({ ok: true, note: null });
    expect(server.requests.filter((r) => r === 'POST /ops')).toHaveLength(2);
    expect(store.getState().doc).toEqual(start);
    expect((await persistence.listChangeSets()).map((s) => [s.name, s.opCount, s.closed])).toEqual([
      ['되돌리기: 많이', count, true],
      ['많이', count, true],
    ]);
    store.getState().undo();
    expect(store.getState().doc.nodes['a']!.style).toEqual({ width: count });
  });
});
