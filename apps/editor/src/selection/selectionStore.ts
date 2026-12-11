// Which nodes the user has selected, hovered or is editing text in. The canvas
// overlay (T1.9), the property panel (T1.10) and the layer panel (T1.11) all
// read and write this one store. Selection is not part of the document, so it
// is kept out of the editor store and out of undo.
import type { CanvasDocument, NodeId } from '@linkly/ir';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { surfaceRootId, type EditorStore } from '../store';

/** replace: only these ids. add: these ids too. toggle: flip each id. */
export type SelectMode = 'replace' | 'add' | 'toggle';

export interface SelectionState {
  /** In selection order, no duplicates. The last one is the primary selection. */
  selected: readonly NodeId[];
  hovered: NodeId | null;
  /** The text node being edited in place, if any. */
  editingText: NodeId | null;
  select(ids: readonly NodeId[], mode?: SelectMode): void;
  clear(): void;
  setHovered(id: NodeId | null): void;
  setEditingText(id: NodeId | null): void;
  /** Drops every id that is no longer a node of `doc`. */
  prune(doc: CanvasDocument): void;
  /** Drops every selected, hovered or edited id `keep` says no to. */
  keepOnly(keep: (id: NodeId) => boolean): void;
}

export type SelectionStore = StoreApi<SelectionState>;

const unique = (ids: readonly NodeId[]): NodeId[] => [...new Set(ids)];

const sameIds = (a: readonly NodeId[], b: readonly NodeId[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export function createSelectionStore(): SelectionStore {
  return createStore<SelectionState>()((set, get) => ({
    selected: [],
    hovered: null,
    editingText: null,

    select(ids, mode = 'replace') {
      const current = get().selected;
      let next: NodeId[];
      if (mode === 'replace') {
        next = unique(ids);
      } else if (mode === 'add') {
        next = unique([...current, ...ids]);
      } else {
        const flipped = new Set(current);
        for (const id of unique(ids)) {
          if (flipped.has(id)) flipped.delete(id);
          else flipped.add(id);
        }
        next = [...flipped];
      }
      // Keep the array identity when nothing changed, so selectors do not re-render.
      if (sameIds(next, current)) return;
      const editing = get().editingText;
      set({
        selected: next,
        ...(editing !== null && !next.includes(editing) && { editingText: null }),
      });
    },

    clear() {
      const { selected, editingText } = get();
      if (selected.length === 0 && editingText === null) return;
      set({ selected: [], editingText: null });
    },

    setHovered(id) {
      if (get().hovered !== id) set({ hovered: id });
    },

    setEditingText(id) {
      if (get().editingText !== id) set({ editingText: id });
    },

    prune(doc) {
      get().keepOnly((id) => Object.hasOwn(doc.nodes, id));
    },

    keepOnly(keep) {
      const { selected, hovered, editingText } = get();
      const kept = selected.filter(keep);
      const changes: Partial<SelectionState> = {};
      if (kept.length !== selected.length) changes.selected = kept;
      if (hovered !== null && !keep(hovered)) changes.hovered = null;
      if (editingText !== null && !keep(editingText)) changes.editingText = null;
      if (Object.keys(changes).length > 0) set(changes);
    },
  }));
}

/** True when `id` is `root` or lies under it. */
function isUnder(id: NodeId, root: NodeId, getParent: (id: NodeId) => NodeId | undefined) {
  let current: NodeId | undefined = id;
  for (let steps = 0; current !== undefined && steps < 10_000; steps++) {
    if (current === root) return true;
    current = getParent(current);
  }
  return false;
}

/**
 * Keeps `selection` free of deleted nodes: after every document change in
 * `editor` (an op, undo, redo, a loaded document) ids that no longer exist are
 * dropped. When the surface changes (into or out of a component's original,
 * an undo that goes back to the other one, its component removed) ids outside
 * the new surface's tree are dropped too. Returns the function that stops it.
 */
export function bindSelectionToDocument(
  selection: SelectionStore,
  editor: EditorStore,
): () => void {
  selection.getState().prune(editor.getState().doc);
  return editor.subscribe((state, previous) => {
    if (state.doc !== previous.doc) selection.getState().prune(state.doc);
    if (state.surface !== previous.surface) {
      const root = surfaceRootId(state.doc, state.surface);
      selection.getState().keepOnly((id) => root !== null && isUnder(id, root, state.getParent));
    }
  });
}

/**
 * Puts `editor` back on the base style whenever the primary selection (the
 * last selected id) changes or the selection is no longer exactly one node,
 * so a state tab never carries over to another node and never outlives the
 * tabs (which only a single selection shows). Returns the function that stops it.
 */
export function bindInteractionStateToSelection(
  selection: SelectionStore,
  editor: EditorStore,
): () => void {
  return selection.subscribe((state, previous) => {
    if (state.selected.length !== 1 || state.selected.at(-1) !== previous.selected.at(-1)) {
      editor.getState().setInteractionState(null);
    }
  });
}

/** The editor's one selection store (one canvas per editor tab, like `canvasStore`). */
export const selectionStore: SelectionStore = createSelectionStore();

export function useSelection<T>(selector: (state: SelectionState) => T): T {
  return useStore(selectionStore, selector);
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // For e2e tests only, like window.__linklyStore. Dropped from production builds.
  (window as Window & { __linklySelectionStore?: SelectionStore }).__linklySelectionStore =
    selectionStore;
}
