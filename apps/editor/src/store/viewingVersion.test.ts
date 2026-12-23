// Showing a past version read-only: enterVersion, exitVersion, and the one
// place in the store that refuses ops meanwhile.
import type { CanvasDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { componentDocument, variantDocument } from '../canvas/componentTestDocument';
import { createEditorStore, editedDoc, PAGE_SURFACE } from '.';
import { frame, smallDocument } from './testDocument';

const V1 = { id: 'version-1', name: 'v1', seq: 3 };

/** smallDocument with only root → old. */
const oldDocument = (): CanvasDocument => ({
  ...smallDocument(),
  nodes: { root: frame('root', { children: ['old'] }), old: frame('old') },
});

/** A store with one edit to undo and one to redo, and a listener that hears every op event. */
function setup() {
  const store = createEditorStore({ doc: smallDocument() });
  const { dispatch, undo } = store.getState();
  dispatch({ t: 'setStyle', id: 'a', patch: { width: 100 } });
  dispatch({ t: 'setStyle', id: 'b', patch: { width: 200 } });
  undo();
  const heard = vi.fn();
  store.getState().subscribeOps(heard);
  return { store, heard };
}

describe('enterVersion', () => {
  it('shows the version and keeps the edited document', () => {
    const { store } = setup();
    const edited = store.getState().doc;
    const old = oldDocument();
    expect(store.getState().enterVersion(V1, old)).toBe(true);
    expect(store.getState().doc).toBe(old);
    expect(store.getState().viewing?.version).toEqual(V1);
    expect(store.getState().getParent('old')).toBe('root');
    expect(store.getState().getParent('a')).toBeUndefined();
    expect(editedDoc(store.getState())).toBe(edited);
  });

  it('refuses every way to change the document, and tells no listener', () => {
    const { store, heard } = setup();
    const old = oldDocument();
    store.getState().enterVersion(V1, old);
    const refused = { ok: false, error: 'VIEWING_VERSION' };
    const { dispatch, undo, redo, beginTransaction } = store.getState();
    expect(dispatch({ t: 'setStyle', id: 'old', patch: { width: 1 } })).toEqual(refused);
    expect(dispatch([{ t: 'remove', id: 'old' }], { label: 'x' })).toEqual(refused);
    expect(undo()).toEqual(refused);
    expect(redo()).toEqual(refused);
    expect(beginTransaction('이동')).toEqual(refused);
    expect(store.getState().doc).toBe(old);
    expect(store.getState().transaction).toBeNull();
    expect(heard).not.toHaveBeenCalled();
  });

  it('does nothing during a transaction', () => {
    const { store } = setup();
    store.getState().beginTransaction('이동');
    const { doc } = store.getState();
    expect(store.getState().enterVersion(V1, oldDocument())).toBe(false);
    expect(store.getState().doc).toBe(doc);
    expect(store.getState().viewing).toBeNull();
  });

  it('still allows another breakpoint and surface', () => {
    const store = createEditorStore({ doc: smallDocument() });
    const doc = componentDocument();
    const id = Object.keys(doc.components)[0]!;
    store.getState().enterVersion(V1, doc);
    store.getState().setBreakpoint('mobile');
    expect(store.getState().breakpoint).toBe('mobile');
    expect(store.getState().setSurface({ kind: 'component', id })).toBe(true);
    // The page document has no such component: back to the page.
    store.getState().exitVersion();
    expect(store.getState().surface).toEqual(PAGE_SURFACE);
  });
});

describe('exitVersion', () => {
  it('brings back the document, the surface and both history stacks, which work again', () => {
    const { store, heard } = setup();
    const before = store.getState();
    store.getState().enterVersion(V1, oldDocument());
    expect(store.getState().exitVersion()).toBe(true);
    const after = store.getState();
    expect(after.doc).toBe(before.doc);
    expect(after.surface).toEqual(before.surface);
    expect(after.undoStack).toEqual(before.undoStack);
    expect(after.redoStack).toEqual(before.redoStack);
    expect(after.undoStack).toHaveLength(1);
    expect(after.redoStack).toHaveLength(1);
    expect(after.viewing).toBeNull();
    expect(after.getParent('a')).toBe('root');

    expect(after.undo()).toEqual({ ok: true });
    expect(store.getState().doc.nodes['a']?.style).toEqual({});
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('returns to the edited document after several versions, not to the one before', () => {
    const { store } = setup();
    const edited = store.getState().doc;
    store.getState().enterVersion(V1, oldDocument());
    store.getState().enterVersion({ id: 'version-2', name: 'v2', seq: 4 }, oldDocument());
    expect(store.getState().viewing?.version.name).toBe('v2');
    store.getState().exitVersion();
    expect(store.getState().doc).toBe(edited);
  });

  it('brings back a component surface the version did not have', () => {
    const doc = componentDocument();
    const id = Object.keys(doc.components)[0]!;
    const store = createEditorStore({ doc });
    store.getState().setSurface({ kind: 'component', id });
    store.getState().enterVersion(V1, oldDocument());
    expect(store.getState().surface).toEqual(PAGE_SURFACE);
    store.getState().exitVersion();
    expect(store.getState().surface).toEqual({ kind: 'component', id });
  });

  it('brings back the chosen variant, also after several versions; a version has none', () => {
    const doc = variantDocument();
    const store = createEditorStore({ doc });
    store.getState().setSurface({ kind: 'component', id: 'cmp_row' });
    store.getState().setVariantTarget('tone', 'dark');
    store.getState().setVariantTarget('size', 'lg');
    store.getState().setVariantWriteAxis('tone');
    store.getState().enterVersion(V1, doc);
    expect(store.getState().variantTarget).toBeNull();
    expect(store.getState().variantWriteAxis).toBeNull();
    store.getState().setVariantTarget('size', 'sm');
    store.getState().enterVersion({ id: 'version-2', name: 'v2', seq: 4 }, doc);
    store.getState().exitVersion();
    expect(store.getState().variantTarget).toEqual({ tone: 'dark', size: 'lg' });
    expect(store.getState().variantWriteAxis).toBe('tone');
  });

  it('brings back the interaction state, but not when the breakpoint left desktop', () => {
    const { store } = setup();
    store.getState().setInteractionState('hover');
    store.getState().enterVersion(V1, oldDocument());
    expect(store.getState().interactionState).toBeNull();
    store.getState().exitVersion();
    expect(store.getState().interactionState).toBe('hover');

    store.getState().enterVersion(V1, oldDocument());
    store.getState().setBreakpoint('mobile');
    store.getState().exitVersion();
    expect(store.getState().interactionState).toBeNull();
  });

  it('is false with no version shown, and after a loaded document ended the view', () => {
    const { store } = setup();
    expect(store.getState().exitVersion()).toBe(false);
    store.getState().enterVersion(V1, oldDocument());
    const next = smallDocument();
    store.getState().loadDocument(next);
    expect(store.getState().viewing).toBeNull();
    expect(store.getState().exitVersion()).toBe(false);
    expect(store.getState().doc).toBe(next);
  });
});
