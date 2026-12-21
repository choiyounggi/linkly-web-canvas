import { applyOps, type Op } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { createEditorStore, selectCanRedo, selectCanUndo, type OpEvent } from './editorStore';
import { smallDocument, wideDocument } from './testDocument';

const setup = () => {
  const store = createEditorStore({ doc: smallDocument() });
  const events: OpEvent[] = [];
  store.getState().subscribeOps((event) => events.push(event));
  return { state: () => store.getState(), events };
};

/** Drag step i: 'label' alternates between frames b and a, landing at a changing index. */
const dragStep = (i: number): Op =>
  i % 2 === 0
    ? { t: 'move', id: 'label', parent: 'b', index: 0 }
    : { t: 'move', id: 'label', parent: 'a', index: i % 4 === 1 ? 0 : 1 };

describe('transactions', () => {
  it('folds 60 drag moves into one entry that a single undo reverts', () => {
    const { state } = setup();
    const start = state().doc;
    expect(state().beginTransaction('drag label')).toEqual({ ok: true });
    for (let i = 0; i < 60; i++) expect(state().dispatch(dragStep(i))).toEqual({ ok: true });
    expect(state().undoStack).toEqual([]);
    expect(state().docVersion).toBe(60);
    expect(state().getParent('label')).toBe('a');

    expect(state().commitTransaction()).toEqual({ ok: true });
    const end = state().doc;
    expect(state().transaction).toBeNull();
    expect(state().undoStack).toHaveLength(1);
    expect(state().undoStack[0]?.label).toBe('drag label');
    expect(state().undoStack[0]?.ops).toHaveLength(60);

    expect(state().undo()).toEqual({ ok: true });
    expect(state().doc).toEqual(start);
    expect(state().getParent('label')).toBe('root');

    expect(state().redo()).toEqual({ ok: true });
    expect(state().doc).toEqual(end);
  });

  it('shows each op in the doc right away and tells listeners during the drag', () => {
    const { state, events } = setup();
    state().beginTransaction('drag');
    state().dispatch(dragStep(0));
    expect(state().doc.nodes.b?.children).toEqual(['label']);
    expect(state().transaction?.ops).toEqual([dragStep(0)]);
    expect(events.map((e) => e.source)).toEqual(['dispatch']);
  });

  it('cancel restores the starting doc, records no entry and reports source cancel', () => {
    const { state, events } = setup();
    state().dispatch({ t: 'setText', id: 'label', text: 'before drag' });
    state().undo();
    const start = state().doc;
    state().beginTransaction('drag');
    for (let i = 0; i < 5; i++) state().dispatch(dragStep(i));

    expect(state().cancelTransaction()).toEqual({ ok: true });

    expect(state().doc).toEqual(start);
    expect(state().transaction).toBeNull();
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toHaveLength(1);
    expect(state().getParent('label')).toBe('root');
    const cancel = events.at(-1);
    expect(cancel?.source).toBe('cancel');
    expect(cancel?.label).toBe('취소: drag');
    expect(cancel?.ops).toHaveLength(5);
    expect(cancel?.docVersion).toBe(state().docVersion);
  });

  it('commit reports the whole transaction once as a commit event, inverses in undo order', () => {
    const { state, events } = setup();
    const start = state().doc;
    state().beginTransaction('drag');
    for (let i = 0; i < 5; i++) state().dispatch(dragStep(i));
    const end = state().doc;
    const versionBefore = state().docVersion;
    expect(state().commitTransaction()).toEqual({ ok: true });

    const commits = events.filter((e) => e.source === 'commit');
    expect(commits).toHaveLength(1);
    const [commit] = commits;
    expect(events.at(-1)).toBe(commit);
    expect(commit?.label).toBe('drag');
    // Each step inside the transaction went out labeled by its op type.
    expect(events.filter((e) => e.source === 'dispatch').map((e) => e.label)).toEqual(
      Array.from({ length: 5 }, () => 'move'),
    );
    expect(commit?.ops).toEqual([0, 1, 2, 3, 4].map(dragStep));
    expect(commit?.inverses).toEqual(state().undoStack[0]?.inverses);
    expect(commit?.docVersion).toBe(versionBefore);
    expect(state().docVersion).toBe(versionBefore);
    // Applied in the given order, the inverses take the doc back to where the drag started.
    expect(applyOps(end, commit?.inverses ?? []).doc).toEqual(start);
  });

  it('commit with nothing recorded reports no event', () => {
    const { state, events } = setup();
    state().beginTransaction('drag');
    state().dispatch({ t: 'move', id: 'label', parent: 'root', index: 2 });
    expect(state().commitTransaction()).toEqual({ ok: true });
    expect(events).toEqual([]);
  });

  it('a commit event listener cannot corrupt the history by mutating the event', () => {
    const { state, events } = setup();
    state().beginTransaction('drag');
    state().dispatch(dragStep(0));
    state().commitTransaction();
    const commit = events.at(-1);
    commit?.ops.pop();
    commit?.inverses.pop();
    expect(state().undoStack[0]?.ops).toHaveLength(1);
    expect(state().undoStack[0]?.inverses).toHaveLength(1);
  });

  it('commit clears the redo stack', () => {
    const { state } = setup();
    state().dispatch({ t: 'setText', id: 'label', text: 'x' });
    state().undo();
    state().beginTransaction('drag');
    state().dispatch(dragStep(0));
    state().commitTransaction();
    expect(state().redoStack).toEqual([]);
  });

  it('rejects a nested begin and keeps the running transaction', () => {
    const { state } = setup();
    state().beginTransaction('outer');
    expect(state().beginTransaction('inner')).toEqual({ ok: false, error: 'TRANSACTION_ACTIVE' });
    expect(state().transaction?.label).toBe('outer');
  });

  it('rejects undo and redo during a transaction', () => {
    const { state } = setup();
    state().dispatch({ t: 'setText', id: 'label', text: 'x' });
    state().dispatch({ t: 'setText', id: 'label', text: 'y' });
    state().undo();
    state().beginTransaction('drag');
    state().dispatch(dragStep(0));

    expect(selectCanUndo(state())).toBe(false);
    expect(selectCanRedo(state())).toBe(false);
    expect(state().undo()).toEqual({ ok: false, error: 'TRANSACTION_ACTIVE' });
    expect(state().redo()).toEqual({ ok: false, error: 'TRANSACTION_ACTIVE' });
    expect(state().doc.nodes.b?.children).toEqual(['label']);
    expect(state().undoStack).toHaveLength(1);
    expect(state().redoStack).toHaveLength(1);
  });

  it('a failing op inside a transaction changes nothing and the transaction goes on', () => {
    const { state } = setup();
    state().beginTransaction('drag');
    state().dispatch(dragStep(0));
    const before = state().transaction;
    const result = state().dispatch({ t: 'move', id: 'a', parent: 'a1', index: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: 'CYCLE' } });
    expect(state().transaction).toBe(before);
    expect(state().commitTransaction()).toEqual({ ok: true });
    expect(state().undoStack).toHaveLength(1);
  });

  it('commit of a transaction that changed nothing records no entry', () => {
    const { state } = setup();
    const start = state().doc;
    state().beginTransaction('drag');
    state().dispatch({ t: 'move', id: 'label', parent: 'root', index: 2 });
    expect(state().commitTransaction()).toEqual({ ok: true });
    expect(state().undoStack).toEqual([]);
    expect(state().doc).toBe(start);
    expect(state().docVersion).toBe(0);
  });

  it('cancel of a transaction that changed nothing reports no event', () => {
    const { state, events } = setup();
    state().beginTransaction('drag');
    expect(state().cancelTransaction()).toEqual({ ok: true });
    expect(state().transaction).toBeNull();
    expect(events).toEqual([]);
  });

  it('commit and cancel without a transaction report NO_TRANSACTION', () => {
    const { state } = setup();
    expect(state().commitTransaction()).toEqual({ ok: false, error: 'NO_TRANSACTION' });
    expect(state().cancelTransaction()).toEqual({ ok: false, error: 'NO_TRANSACTION' });
  });

  it('moves a node 60 times in a 2000-node document within a second', () => {
    // root + 40 groups + 40 × 49 leaves = 2001 nodes
    const doc = wideDocument(40, 49);
    expect(Object.keys(doc.nodes)).toHaveLength(2001);
    const store = createEditorStore({ doc });
    const state = () => store.getState();

    const started = performance.now();
    state().beginTransaction('drag');
    for (let i = 0; i < 60; i++) {
      const result = state().dispatch({ t: 'move', id: 'g0_l0', parent: `g${i % 40}`, index: 0 });
      expect(result.ok).toBe(true);
    }
    state().commitTransaction();
    const total = performance.now() - started;

    console.info(
      `[perf] 2001 nodes, 60 moves + commit: ${total.toFixed(1)} ms total, ` +
        `${(total / 60).toFixed(2)} ms per op`,
    );
    expect(state().undoStack).toHaveLength(1);
    expect(total).toBeLessThan(1000);
  });
});
