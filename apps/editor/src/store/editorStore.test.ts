import {
  createId,
  createSequentialIdGenerator,
  OpError,
  planDetachInstance,
  planExtractComponent,
  type Op,
} from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import {
  createEditorStore,
  PAGE_SURFACE,
  selectCanRedo,
  selectCanUndo,
  surfaceIn,
  surfaceRootId,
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
        surface: { kind: 'page' },
      },
    ]);
    expect(events).toEqual([
      {
        ops: [setText('label', 'Bye')],
        inverses: [setText('label', 'Hello')],
        source: 'dispatch',
        docVersion: 1,
        label: 'Edit label',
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

  it('labels dispatch by its label or op types, and undo and redo by the entry undone', () => {
    const { state, events } = setup();
    state().dispatch(setText('label', 'one'), { label: '글자 바꾸기' });
    state().dispatch([setText('label', 'two'), { t: 'move', id: 'b', parent: 'a', index: 0 }]);
    state().undo();
    state().undo();
    state().redo();
    expect(events.map((e) => [e.source, e.label])).toEqual([
      ['dispatch', '글자 바꾸기'],
      ['dispatch', 'setText, move'],
      ['undo', '실행 취소: setText, move'],
      ['undo', '실행 취소: 글자 바꾸기'],
      ['redo', '다시 실행: 글자 바꾸기'],
    ]);
  });

  it('reports no event (so no label) for undo with nothing to undo', () => {
    const { state, events } = setup();
    expect(state().undo()).toEqual({ ok: false, error: 'NOTHING_TO_UNDO' });
    expect(state().redo()).toEqual({ ok: false, error: 'NOTHING_TO_REDO' });
    expect(events).toEqual([]);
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

describe('surface', () => {
  /** smallDocument with `label` made into component Label; returns the store and the component id. */
  const withLabelComponent = () => {
    const ctx = setup();
    const ops = planExtractComponent(ctx.state().doc, {
      ids: ['label'],
      name: 'Label',
      expose: [],
      newId: createSequentialIdGenerator(),
    });
    expect(ctx.state().dispatch(ops)).toEqual({ ok: true });
    const id = Object.keys(ctx.state().doc.components)[0]!;
    return { ...ctx, id };
  };

  it('starts on the page and roots it at the first page', () => {
    const { state } = setup();
    expect(state().surface).toEqual({ kind: 'page' });
    expect(surfaceRootId(state().doc, state().surface)).toBe('root');
  });

  it('shows a component and roots it at the component root', () => {
    const { state, id } = withLabelComponent();
    expect(state().setSurface({ kind: 'component', id })).toBe(true);
    expect(state().surface).toEqual({ kind: 'component', id });
    expect(surfaceRootId(state().doc, state().surface)).toBe(state().doc.components[id]!.root);
  });

  it('refuses a component the document lacks, and any change during a transaction', () => {
    const { state, id } = withLabelComponent();
    expect(state().setSurface({ kind: 'component', id: 'ghost' })).toBe(false);
    expect(state().surface).toEqual({ kind: 'page' });
    state().beginTransaction('drag');
    expect(state().setSurface({ kind: 'component', id })).toBe(false);
    expect(state().surface).toEqual({ kind: 'page' });
  });

  it('records the surface on each entry and goes back to it on undo and redo', () => {
    const { state, id } = withLabelComponent();
    const root = state().doc.components[id]!.root;
    state().setSurface({ kind: 'component', id });
    expect(state().dispatch({ t: 'setMeta', id: root, patch: { name: 'Edited' } })).toEqual({
      ok: true,
    });
    expect(state().undoStack.at(-1)!.surface).toEqual({ kind: 'component', id });

    state().setSurface(PAGE_SURFACE);
    state().undo();
    expect(state().surface).toEqual({ kind: 'component', id });
    state().setSurface(PAGE_SURFACE);
    state().redo();
    expect(state().surface).toEqual({ kind: 'component', id });
  });

  it('goes back to the page when the shown component is removed by an undo', () => {
    const { state, id } = withLabelComponent();
    state().setSurface({ kind: 'component', id });
    // Undoing the extract (made on the page) removes the component.
    state().undo();
    expect(state().doc.components).toEqual({});
    expect(state().surface).toEqual({ kind: 'page' });
    expect(surfaceIn(state().doc, { kind: 'component', id })).toEqual({ kind: 'page' });
  });

  it('goes back to the page when an op removes the shown component', () => {
    const { state, id } = withLabelComponent();
    state().setSurface({ kind: 'component', id });
    const instance = state().doc.nodes['root']!.children[2]!;
    const ops: Op[] = [
      ...planDetachInstance(state().doc, { id: instance, newId: createId }),
      { t: 'removeComponent', id },
    ];
    expect(state().dispatch(ops)).toEqual({ ok: true });
    expect(state().doc.components).toEqual({});
    expect(state().surface).toEqual({ kind: 'page' });
  });

  it('keeps the component across loadDocument when the new doc has it, else the page', () => {
    const { state, id } = withLabelComponent();
    state().setSurface({ kind: 'component', id });
    state().loadDocument(structuredClone(state().doc));
    expect(state().surface).toEqual({ kind: 'component', id });
    state().loadDocument(smallDocument());
    expect(state().surface).toEqual({ kind: 'page' });
  });

  it('has no root for a document without pages', () => {
    const doc = { ...smallDocument(), pages: {} };
    expect(surfaceRootId(doc, PAGE_SURFACE)).toBeNull();
  });

  it('goes back to the base style when the surface changes, by any route', () => {
    const { state, id } = withLabelComponent();
    state().setInteractionState('hover');
    state().setSurface({ kind: 'component', id });
    expect(state().interactionState).toBeNull();

    // Same surface again (a new but equal object): the state stays.
    state().setInteractionState('focus');
    state().setSurface({ kind: 'component', id });
    expect(state().interactionState).toBe('focus');

    // An undo that goes back to the page (removing the component) resets it too.
    state().undo();
    expect(state().surface).toEqual({ kind: 'page' });
    expect(state().interactionState).toBeNull();
  });

  it('goes back to the base style when one component original gives way to another', () => {
    const { state, id } = withLabelComponent();
    const ops = planExtractComponent(state().doc, {
      ids: ['b'],
      name: 'Box',
      expose: [],
      newId: createId,
    });
    expect(state().dispatch(ops)).toEqual({ ok: true });
    const other = Object.keys(state().doc.components).find((key) => key !== id)!;
    expect(other).toBeDefined();
    expect(state().setSurface({ kind: 'component', id })).toBe(true);
    state().setInteractionState('hover');
    expect(state().setSurface({ kind: 'component', id: other })).toBe(true);
    expect(state().interactionState).toBeNull();
  });

  it('resets the state on a loadDocument that leaves the shown component, not on one that keeps it', () => {
    const { state, id } = withLabelComponent();
    state().setSurface({ kind: 'component', id });
    state().setInteractionState('active');
    state().loadDocument(structuredClone(state().doc));
    expect(state().interactionState).toBe('active');
    state().loadDocument(smallDocument());
    expect(state().interactionState).toBeNull();
  });
});

describe('interactionState', () => {
  it('starts at the base style and changes without touching the document or history', () => {
    const { state, events } = setup();
    expect(state().interactionState).toBeNull();
    expect(state().setInteractionState('hover')).toBe(true);
    expect(state().interactionState).toBe('hover');
    expect(state().setInteractionState(null)).toBe(true);
    expect(state().interactionState).toBeNull();
    expect(state().docVersion).toBe(0);
    expect(state().undoStack).toEqual([]);
    expect(events).toEqual([]);
  });

  it('refuses a state while the breakpoint is not desktop', () => {
    const { state } = setup();
    state().setBreakpoint('tablet');
    expect(state().setInteractionState('hover')).toBe(false);
    expect(state().interactionState).toBeNull();
    // Going back to the base style is always allowed.
    expect(state().setInteractionState(null)).toBe(true);
  });

  it('goes back to the base style when the breakpoint leaves desktop, and stays there', () => {
    const { state } = setup();
    state().setInteractionState('disabled');
    state().setBreakpoint('desktop');
    expect(state().interactionState).toBe('disabled');
    state().setBreakpoint('mobile');
    expect(state().interactionState).toBeNull();
    state().setBreakpoint('desktop');
    expect(state().interactionState).toBeNull();
  });

  it('keeps the state through an edit, its undo and redo on the same surface', () => {
    const { state } = setup();
    state().setInteractionState('hover');
    state().dispatch({ t: 'setStyle', id: 'a', state: 'hover', patch: { background: 'red' } });
    expect(state().doc.nodes['a']!.states).toEqual({ hover: { background: 'red' } });
    state().undo();
    expect(state().doc.nodes['a']!.states).toBeUndefined();
    state().redo();
    expect(state().interactionState).toBe('hover');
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
