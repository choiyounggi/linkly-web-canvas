import { describe, expect, it } from 'vitest';
import { createEditorStore } from '../store';
import { componentDocument } from '../canvas/componentTestDocument';
import { smallDocument } from '../store/testDocument';
import {
  bindInteractionStateToSelection,
  bindSelectionToDocument,
  createSelectionStore,
} from './selectionStore';

describe('selection store', () => {
  it('replaces, adds and toggles ids without duplicates, keeping order', () => {
    const store = createSelectionStore();
    store.getState().select(['a', 'b', 'a']);
    expect(store.getState().selected).toEqual(['a', 'b']);
    store.getState().select(['b', 'c'], 'add');
    expect(store.getState().selected).toEqual(['a', 'b', 'c']);
    store.getState().select(['a', 'd'], 'toggle');
    expect(store.getState().selected).toEqual(['b', 'c', 'd']);
  });

  it('keeps the same array when a select changes nothing', () => {
    const store = createSelectionStore();
    store.getState().select(['a', 'b']);
    const before = store.getState().selected;
    store.getState().select(['a', 'b']);
    store.getState().select(['b'], 'add');
    expect(store.getState().selected).toBe(before);
  });

  it('treats an empty replace as clearing, and clear also stops text editing', () => {
    const store = createSelectionStore();
    store.getState().select(['a']);
    store.getState().setEditingText('a');
    store.getState().select([]);
    expect(store.getState().selected).toEqual([]);
    expect(store.getState().editingText).toBeNull();

    store.getState().select(['b']);
    store.getState().setEditingText('b');
    store.getState().clear();
    expect(store.getState()).toMatchObject({ selected: [], editingText: null });
  });

  it('stops text editing when the edited node leaves the selection', () => {
    const store = createSelectionStore();
    store.getState().select(['a', 'b']);
    store.getState().setEditingText('a');
    store.getState().select(['a'], 'toggle');
    expect(store.getState().editingText).toBeNull();
  });

  it('prunes ids that are not nodes of the document, and nothing else', () => {
    const store = createSelectionStore();
    const doc = smallDocument();
    store.getState().select(['a', 'ghost', 'b']);
    store.getState().setHovered('ghost');
    store.getState().setEditingText('label');
    store.getState().prune(doc);
    expect(store.getState()).toMatchObject({
      selected: ['a', 'b'],
      hovered: null,
      editingText: 'label',
    });
    const kept = store.getState().selected;
    store.getState().prune(doc);
    expect(store.getState().selected).toBe(kept);
  });

  it('drops a node from the selection when an op removes it, and on undo it stays dropped', () => {
    const editor = createEditorStore({ doc: smallDocument() });
    const selection = createSelectionStore();
    const stop = bindSelectionToDocument(selection, editor);
    selection.getState().select(['a', 'a1', 'b']);

    const result = editor.getState().dispatch({ t: 'remove', id: 'a' });
    expect(result).toEqual({ ok: true });
    expect(selection.getState().selected).toEqual(['b']);

    editor.getState().undo();
    expect(selection.getState().selected).toEqual(['b']);
    stop();
    editor.getState().dispatch({ t: 'remove', id: 'b' });
    expect(selection.getState().selected).toEqual(['b']);
  });

  it('prunes at bind time against the current document', () => {
    const editor = createEditorStore({ doc: smallDocument() });
    const selection = createSelectionStore();
    selection.getState().select(['missing', 'root']);
    const stop = bindSelectionToDocument(selection, editor);
    expect(selection.getState().selected).toEqual(['root']);
    stop();
  });

  it('keepOnly drops selected, hovered and edited ids it says no to, and keeps the array otherwise', () => {
    const store = createSelectionStore();
    store.getState().select(['a', 'b', 'label']);
    store.getState().setHovered('b');
    store.getState().setEditingText('label');
    const kept = store.getState().selected;
    store.getState().keepOnly(() => true);
    expect(store.getState().selected).toBe(kept);
    store.getState().keepOnly((id) => id === 'a');
    expect(store.getState()).toMatchObject({ selected: ['a'], hovered: null, editingText: null });
    store.getState().keepOnly(() => false);
    expect(store.getState().selected).toEqual([]);
  });

  it('drops ids outside the component root when the surface switches to its original', () => {
    const editor = createEditorStore({ doc: componentDocument() });
    const selection = createSelectionStore();
    const stop = bindSelectionToDocument(selection, editor);
    selection.getState().select(['inst1', 'inner', 'name']);
    expect(editor.getState().setSurface({ kind: 'component', id: 'cmp_row' })).toBe(true);
    expect(selection.getState().selected).toEqual(['inner', 'name']);
    expect(editor.getState().setSurface({ kind: 'page' })).toBe(true);
    expect(selection.getState().selected).toEqual([]);
    stop();
  });
});

describe('bindInteractionStateToSelection', () => {
  const setup = () => {
    const editor = createEditorStore({ doc: smallDocument() });
    const selection = createSelectionStore();
    const stops = [
      bindSelectionToDocument(selection, editor),
      bindInteractionStateToSelection(selection, editor),
    ];
    selection.getState().select(['a']);
    editor.getState().setInteractionState('hover');
    return { editor, selection, stop: () => stops.forEach((stop) => stop()) };
  };

  it('goes back to the base style when another node becomes the primary selection', () => {
    const { editor, selection, stop } = setup();
    selection.getState().select(['b']);
    expect(editor.getState().interactionState).toBeNull();
    stop();
  });

  it('keeps the state while the same single node stays selected, also on hover changes', () => {
    const { editor, selection, stop } = setup();
    selection.getState().setHovered('b');
    selection.getState().select(['a']);
    expect(editor.getState().interactionState).toBe('hover');
    stop();
  });

  it('goes back to the base style when another node joins, even with the same primary', () => {
    const { editor, selection, stop } = setup();
    // A marquee or Shift-click that keeps `a` last: two nodes, no state tabs.
    selection.getState().select(['b', 'a']);
    expect(selection.getState().selected.at(-1)).toBe('a');
    expect(editor.getState().interactionState).toBeNull();
    stop();
  });

  it('resets on clearing the selection and when the selected node is removed', () => {
    const { editor, selection, stop } = setup();
    selection.getState().clear();
    expect(editor.getState().interactionState).toBeNull();
    selection.getState().select(['a']);
    editor.getState().setInteractionState('focus');
    editor.getState().dispatch({ t: 'remove', id: 'a' });
    expect(selection.getState().selected).toEqual([]);
    expect(editor.getState().interactionState).toBeNull();
    stop();
  });

  it('stops after its unsubscribe', () => {
    const { editor, selection, stop } = setup();
    stop();
    selection.getState().select(['b']);
    expect(editor.getState().interactionState).toBe('hover');
  });
});
