import { OpError, type Op } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import {
  createEditorStore,
  selectCanRedo,
  selectCanUndo,
  UNDO_LIMIT,
  type OpEvent,
} from './editorStore';
import { smallDocument, text } from './testDocument';

const setText = (id: string, value: string): Op => ({ t: 'setText', id, text: value });

const setup = () => {
  const store = createEditorStore({ doc: smallDocument() });
  const events: OpEvent[] = [];
  store.getState().subscribeOps((event) => events.push(event));
  return { store, state: () => store.getState(), events };
};

describe('createEditorStore', () => {
  it('starts from an empty document at version 0 on the desktop breakpoint', () => {
    const state = createEditorStore().getState();
    expect(Object.keys(state.doc.pages)).toHaveLength(1);
    expect(state.docVersion).toBe(0);
    expect(state.undoStack).toEqual([]);
    expect(state.redoStack).toEqual([]);
    expect(state.transaction).toBeNull();
    expect(state.breakpoint).toBe('desktop');
  });
});

describe('dispatch', () => {
  it('applies an op, bumps docVersion, records an undo entry and notifies', () => {
    const { state, events } = setup();
    const result = state().dispatch(setText('label', 'Bye'), { label: 'Edit label' });

    expect(result).toEqual({ ok: true });
    expect(state().doc.nodes.label?.text).toBe('Bye');
    expect(state().docVersion).toBe(1);
    expect(state().undoStack).toEqual([
      {
        label: 'Edit label',
        ops: [setText('label', 'Bye')],
        inverses: [setText('label', 'Hello')],
      },
    ]);
    expect(events).toEqual([
      {
        ops: [setText('label', 'Bye')],
        inverses: [setText('label', 'Hello')],
        source: 'dispatch',
        docVersion: 1,
      },
    ]);
  });

  it('labels an entry with its op types when no label is given', () => {
    const { state } = setup();
    state().dispatch([setText('label', 'x'), { t: 'move', id: 'b', parent: 'a', index: 0 }]);
    expect(state().undoStack[0]?.label).toBe('setText, move');
  });

  it('rejects a failing op with its OpError and leaves every piece of state as it was', () => {
    const { state, events } = setup();
    state().dispatch(setText('label', 'one'));
    const before = state();

    const result = state().dispatch({ t: 'move', id: 'a', parent: 'missing', index: 0 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(OpError);
    expect((result.error as OpError).code).toBe('PARENT_NOT_FOUND');
    expect(state().doc).toBe(before.doc);
    expect(state().docVersion).toBe(before.docVersion);
    expect(state().undoStack).toBe(before.undoStack);
    expect(state().redoStack).toBe(before.redoStack);
    expect(events).toHaveLength(1);
  });

  it('applies a batch all or nothing: a later failing op discards the earlier ones', () => {
    const { state } = setup();
    const before = state().doc;
    const result = state().dispatch([setText('label', 'changed'), { t: 'remove', id: 'root' }]);
    expect(result).toMatchObject({ ok: false, error: { code: 'ROOT_REMOVAL' } });
    expect(state().doc).toBe(before);
    expect(state().getParent('label')).toBe('root');
  });

  it('turns a malformed op into INVALID_OP instead of throwing', () => {
    const { state } = setup();
    const result = state().dispatch({ t: 'nope' } as unknown as Op);
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_OP' } });
  });

  it('records nothing for an op that changes nothing', () => {
    const { state, events } = setup();
    const before = state().doc;
    expect(state().dispatch(setText('label', 'Hello'))).toEqual({ ok: true });
    expect(state().doc).toBe(before);
    expect(state().docVersion).toBe(0);
    expect(state().undoStack).toEqual([]);
    expect(events).toEqual([]);
  });

  it('treats an empty op list as a no-op', () => {
    const { state, events } = setup();
    expect(state().dispatch([])).toEqual({ ok: true });
    expect(state().undoStack).toEqual([]);
    expect(state().docVersion).toBe(0);
    expect(events).toEqual([]);
  });
});

describe('undo and redo', () => {
  it('round-trips several edits back to the start and forward again', () => {
    const { state } = setup();
    const start = state().doc;
    state().dispatch(setText('label', 'one'));
    state().dispatch({ t: 'move', id: 'b', parent: 'a', index: 1 });
    state().dispatch({ t: 'remove', id: 'a1' });
    const end = state().doc;

    for (let i = 0; i < 3; i++) expect(state().undo()).toEqual({ ok: true });
    expect(state().doc).toEqual(start);
    expect(state().redoStack).toHaveLength(3);
    expect(state().docVersion).toBe(6);

    for (let i = 0; i < 3; i++) expect(state().redo()).toEqual({ ok: true });
    expect(state().doc).toEqual(end);
    expect(state().undoStack).toHaveLength(3);
    expect(state().redoStack).toEqual([]);
  });

  it('clears the redo stack when a new op is dispatched', () => {
    const { state } = setup();
    state().dispatch(setText('label', 'one'));
    state().undo();
    expect(selectCanRedo(state())).toBe(true);

    state().dispatch(setText('label', 'two'));
    expect(state().redoStack).toEqual([]);
    expect(selectCanRedo(state())).toBe(false);
  });

  it('keeps the redo stack when the new op changes nothing or fails', () => {
    const { state } = setup();
    state().dispatch(setText('label', 'one'));
    state().undo();
    state().dispatch(setText('label', 'Hello'));
    state().dispatch({ t: 'remove', id: 'missing' });
    expect(state().redoStack).toHaveLength(1);
  });

  it('reports NOTHING_TO_UNDO and NOTHING_TO_REDO on empty stacks', () => {
    const { state, events } = setup();
    expect(selectCanUndo(state())).toBe(false);
    expect(selectCanRedo(state())).toBe(false);
    expect(state().undo()).toEqual({ ok: false, error: 'NOTHING_TO_UNDO' });
    expect(state().redo()).toEqual({ ok: false, error: 'NOTHING_TO_REDO' });
    expect(state().docVersion).toBe(0);
    expect(events).toEqual([]);
  });
});

describe('undo limit', () => {
  it(`keeps the newest ${UNDO_LIMIT} entries and drops the oldest at entry ${UNDO_LIMIT + 1}`, () => {
    const { state } = setup();
    for (let i = 1; i <= UNDO_LIMIT; i++) {
      state().dispatch(setText('label', `v${i}`), { label: `edit ${i}` });
    }
    expect(state().undoStack).toHaveLength(UNDO_LIMIT);
    expect(state().undoStack[0]?.label).toBe('edit 1');

    state().dispatch(setText('label', `v${UNDO_LIMIT + 1}`), { label: `edit ${UNDO_LIMIT + 1}` });
    expect(state().undoStack).toHaveLength(UNDO_LIMIT);
    expect(state().undoStack[0]?.label).toBe('edit 2');
    expect(state().undoStack.at(-1)?.label).toBe(`edit ${UNDO_LIMIT + 1}`);

    while (state().undo().ok);
    expect(state().doc.nodes.label?.text).toBe('v1');
  });
});

describe('subscribeOps', () => {
  it('reports dispatch, undo and redo with what was applied and the new version', () => {
    const { state, events } = setup();
    state().dispatch(setText('label', 'one'));
    state().undo();
    state().redo();
    expect(events.map((e) => [e.source, e.docVersion])).toEqual([
      ['dispatch', 1],
      ['undo', 2],
      ['redo', 3],
    ]);
    expect(events[1]?.ops).toEqual([setText('label', 'Hello')]);
    expect(events[1]?.inverses).toEqual([setText('label', 'one')]);
    expect(events[2]?.ops).toEqual([setText('label', 'one')]);
  });

  it('keeps calling the other listeners when one throws and reports the error', () => {
    const onListenerError = vi.fn();
    const store = createEditorStore({ doc: smallDocument(), onListenerError });
    const boom = new Error('listener failed');
    const before = vi.fn();
    const after = vi.fn();
    store.getState().subscribeOps(before);
    store.getState().subscribeOps(() => {
      throw boom;
    });
    store.getState().subscribeOps(after);

    expect(store.getState().dispatch(setText('label', 'x'))).toEqual({ ok: true });
    expect(before).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(onListenerError).toHaveBeenCalledWith(boom);
    expect(store.getState().doc.nodes.label?.text).toBe('x');
  });

  it('logs a listener error to console.error when no handler is given', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createEditorStore({ doc: smallDocument() });
    store.getState().subscribeOps(() => {
      throw new Error('listener failed');
    });
    store.getState().dispatch(setText('label', 'x'));
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('keeps the history intact when a listener mutates its event', () => {
    const store = createEditorStore({ doc: smallDocument() });
    store.getState().subscribeOps((event) => {
      event.ops.length = 0;
      event.inverses.length = 0;
    });
    store.getState().dispatch(setText('label', 'x'));
    expect(store.getState().undoStack[0]?.inverses).toEqual([setText('label', 'Hello')]);
    store.getState().undo();
    expect(store.getState().doc.nodes.label?.text).toBe('Hello');
  });

  it('stops calling a listener after it unsubscribes, even subscribed twice', () => {
    const store = createEditorStore({ doc: smallDocument() });
    const listener = vi.fn();
    const unsubscribe = store.getState().subscribeOps(listener);
    const unsubscribeAgain = store.getState().subscribeOps(listener);
    store.getState().dispatch(setText('label', 'x'));
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    unsubscribe();
    store.getState().dispatch(setText('label', 'y'));
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribeAgain();
    store.getState().dispatch(setText('label', 'z'));
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('loadDocument', () => {
  it('replaces the doc, clears history and the transaction, resets the version and index', () => {
    const { state, events } = setup();
    state().dispatch(setText('label', 'one'));
    state().dispatch(setText('label', 'two'));
    state().undo();
    state().beginTransaction('drag');
    const next = smallDocument();
    next.nodes.root = { ...next.nodes.root!, children: ['a', 'b', 'label', 'extra'] };
    next.nodes.extra = text('extra', 'Extra');

    state().loadDocument(next);

    expect(state().doc).toBe(next);
    expect(state().docVersion).toBe(0);
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toEqual([]);
    expect(state().transaction).toBeNull();
    expect(state().getParent('extra')).toBe('root');
    expect(state().undo()).toEqual({ ok: false, error: 'NOTHING_TO_UNDO' });
    expect(events).toHaveLength(3);
  });

  it('drops index entries for nodes the new document does not have', () => {
    const { state } = setup();
    state().loadDocument(createEditorStore().getState().doc);
    expect(state().getParent('a1')).toBeUndefined();
  });
});

describe('getParent', () => {
  it('finds parents, and nothing for a root or an unknown id', () => {
    const { state } = setup();
    expect(state().getParent('a1')).toBe('a');
    expect(state().getParent('root')).toBeUndefined();
    expect(state().getParent('missing')).toBeUndefined();
    expect(state().getParent('constructor')).toBeUndefined();
  });
});

describe('setBreakpoint', () => {
  it('changes the breakpoint without touching the document or history', () => {
    const { state, events } = setup();
    const doc = state().doc;
    state().setBreakpoint('mobile');
    expect(state().breakpoint).toBe('mobile');
    expect(state().doc).toBe(doc);
    expect(state().docVersion).toBe(0);
    expect(state().undoStack).toEqual([]);
    expect(events).toEqual([]);
  });
});
