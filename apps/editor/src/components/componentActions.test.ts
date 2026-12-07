import { createSequentialIdGenerator, OpError, type CanvasDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { createSelectionStore } from '../selection/selectionStore';
import { createEditorStore } from '../store';
import { frame, text } from '../store/testDocument';
import {
  createDetachErrorStore,
  createExtractDialogStore,
  detachInstance,
  extractComponent,
} from './componentActions';

/** root ─ s ─ (a "A", b "B", c "C");  root ─ other ─ d "D" */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['s', 'other'] }),
      s: frame('s', { children: ['a', 'b', 'c'] }),
      a: text('a', 'A'),
      b: text('b', 'B'),
      c: text('c', 'C'),
      other: frame('other', { children: ['d'] }),
      d: text('d', 'D'),
    },
    components: {},
    tokens: {},
  };
}

function setup(doc = makeDoc()) {
  const editor = createEditorStore({ doc });
  const dispatch = vi.fn(editor.getState().dispatch);
  editor.setState({ dispatch });
  const selection = createSelectionStore();
  return { editor, dispatch, selection, before: structuredClone(doc) };
}

describe('extractComponent', () => {
  it('sends the whole plan as one dispatch, selects the instance, and one undo restores the document', () => {
    const { editor, dispatch, selection, before } = setup();
    const result = extractComponent(
      editor,
      selection,
      { ids: ['c', 'a', 'b'], name: 'Row', expose: [{ node: 'a', field: 'text', name: 'aText' }] },
      createSequentialIdGenerator(),
    );
    expect(result.ok).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(Array.isArray(dispatch.mock.calls[0]![0])).toBe(true);
    const { doc } = editor.getState();
    const instanceId = result.ok ? result.id : '';
    expect(doc.nodes[instanceId]).toMatchObject({ kind: 'instance', props: {} });
    expect(doc.nodes.s!.children).toEqual([instanceId]);
    expect(Object.values(doc.components)).toMatchObject([
      { name: 'Row', props: [{ name: 'aText', target: { field: 'text' } }] },
    ]);
    expect(selection.getState().selected).toEqual([instanceId]);

    expect(editor.getState().undo().ok).toBe(true);
    expect(editor.getState().doc).toStrictEqual(before);
    expect(editor.getState().redo().ok).toBe(true);
    expect(editor.getState().doc.nodes.s!.children).toEqual([instanceId]);
  });

  it('extracts a single node', () => {
    const { editor, selection } = setup();
    const result = extractComponent(editor, selection, { ids: ['d'], name: 'Label', expose: [] });
    expect(result.ok).toBe(true);
    const { doc } = editor.getState();
    expect(doc.nodes.other!.children).toEqual([result.ok ? result.id : '']);
    const component = Object.values(doc.components)[0]!;
    expect(doc.nodes[component.root]).toMatchObject({ kind: 'text', text: 'D' });
  });

  it('returns the plan’s OpError without dispatching or touching the selection', () => {
    const { editor, dispatch, selection, before } = setup();
    selection.getState().select(['a', 'd']);
    const result = extractComponent(editor, selection, {
      ids: ['a', 'd'],
      name: 'Row',
      expose: [],
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error instanceof OpError && result.error.code).toBe('NOT_SIBLINGS');
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.getState().doc).toStrictEqual(before);
    expect(selection.getState().selected).toEqual(['a', 'd']);
  });

  it('refuses while a drag transaction is open', () => {
    const { editor, dispatch, selection } = setup();
    editor.getState().beginTransaction('drag');
    const result = extractComponent(editor, selection, { ids: ['a'], name: 'Row', expose: [] });
    expect(result).toMatchObject({ ok: false });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('detachInstance', () => {
  it('replaces the instance with a copy of its tree in one dispatch, selects it, and undo brings the instance back', () => {
    const { editor, dispatch, selection } = setup();
    const made = extractComponent(editor, selection, {
      ids: ['a', 'b', 'c'],
      name: 'Row',
      expose: [{ node: 'a', field: 'text', name: 'aText' }],
    });
    const instanceId = made.ok ? made.id : '';
    editor.getState().dispatch({ t: 'setProps', id: instanceId, patch: { aText: 'Hi' } });
    const withInstance = structuredClone(editor.getState().doc);
    dispatch.mockClear();

    const result = detachInstance(editor, selection, instanceId);
    expect(result.ok).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const { doc } = editor.getState();
    const rootId = result.ok ? result.id : '';
    expect(doc.nodes[instanceId]).toBeUndefined();
    expect(doc.nodes.s!.children).toEqual([rootId]);
    const texts = doc.nodes[rootId]!.children.map((id) => doc.nodes[id]!.text);
    expect(texts).toEqual(['Hi', 'B', 'C']);
    expect(selection.getState().selected).toEqual([rootId]);

    editor.getState().undo();
    expect(editor.getState().doc).toStrictEqual(withInstance);
  });

  it('returns an error for a node that is not a local instance, and reports it under that id', () => {
    const { editor, dispatch, selection } = setup();
    const errors = createDetachErrorStore();
    const result = detachInstance(editor, selection, 'a', undefined, errors);
    expect(result.ok).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(errors.getState().errors.a?.message).toBe('분리하지 못했습니다');
    errors.getState().clear();
    expect(errors.getState().errors).toEqual({});
  });
});

describe('extractDialogStore', () => {
  it('remembers the ids and the focused element, and forgets both on close', () => {
    const store = createExtractDialogStore();
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    store.getState().open(['a', 'b']);
    expect(store.getState().request).toEqual({ id: 1, ids: ['a', 'b'], returnFocus: button });
    store.getState().close();
    expect(store.getState().request).toBeNull();
    button.remove();
  });

  it('ignores open while a request is open, then gives the next opening a new id', () => {
    const store = createExtractDialogStore();
    store.getState().open(['a']);
    const first = store.getState().request;
    store.getState().open(['b', 'c']);
    expect(store.getState().request).toBe(first);
    store.getState().close();
    store.getState().open(['b']);
    expect(store.getState().request?.id).not.toBe(first?.id);
    expect(store.getState().request?.ids).toEqual(['b']);
  });

  it('returns focus to the page body when nothing else had focus, even with no ids', () => {
    const store = createExtractDialogStore();
    store.getState().open([]);
    expect(store.getState().request?.returnFocus).toBe(document.body);
  });
});
