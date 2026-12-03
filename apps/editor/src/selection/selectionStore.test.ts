import { describe, expect, it } from 'vitest';
import { createEditorStore } from '../store';
import { smallDocument } from '../store/testDocument';
import { bindSelectionToDocument, createSelectionStore } from './selectionStore';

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
});
