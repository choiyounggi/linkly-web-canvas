// What editing a component's original needs besides the editor store's
// surface: the way back (a stack of entries, one per instance entered through)
// and the sentence the banner shows after an edit the original refused.
import type { NodeId } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { EditorStore, Surface } from '../store';

/** Entered component `component` through `instance`, which sits on surface `from`. */
export interface SurfaceEntry {
  from: Surface;
  component: string;
  instance: NodeId;
}

export interface SurfaceSessionState {
  /** Oldest first; the last one leads back from the surface shown now. */
  entered: readonly SurfaceEntry[];
  /** Why the last delete or insert in the original was refused; null once something else happens. */
  message: string | null;
  setEntered(entered: readonly SurfaceEntry[]): void;
  setMessage(message: string | null): void;
  /**
   * Runs `switchSurface` as an enter or exit: the surface change it makes keeps
   * the stack (the caller pushes or pops it itself).
   */
  internally<T>(switchSurface: () => T): T;
  /** True while `internally` runs. */
  isInternal(): boolean;
}

export type SurfaceSessionStore = StoreApi<SurfaceSessionState>;

export function createSurfaceSessionStore(): SurfaceSessionStore {
  let internal = false;
  return createStore<SurfaceSessionState>()((set, get) => ({
    entered: [],
    message: null,
    setEntered(entered) {
      if (get().entered !== entered) set({ entered });
    },
    setMessage(message) {
      if (get().message !== message) set({ message });
    },
    internally(switchSurface) {
      const outer = internal;
      internal = true;
      try {
        return switchSurface();
      } finally {
        internal = outer;
      }
    },
    isInternal: () => internal,
  }));
}

/**
 * The entries that still lead back after the surface changed to `surface`
 * from outside an enter or exit (undo, redo, another panel's 편집): none on
 * the page; on component C, those up to the last one that entered C (none if
 * no entry did).
 */
export function entriesFor(entered: readonly SurfaceEntry[], surface: Surface): SurfaceEntry[] {
  if (surface.kind === 'page') return [];
  const last = entered.findLastIndex((entry) => entry.component === surface.id);
  return last < 0 ? [] : entered.slice(0, last + 1);
}

/**
 * The message goes away with the next change to the document or the surface.
 * A surface change made outside an enter or exit cuts the stack (entriesFor).
 * Returns the function that stops it.
 */
export function bindSurfaceSession(session: SurfaceSessionStore, editor: EditorStore): () => void {
  return editor.subscribe((state, previous) => {
    const current = session.getState();
    if (state.doc !== previous.doc || state.surface !== previous.surface) {
      current.setMessage(null);
    }
    if (state.surface !== previous.surface && !current.isInternal()) {
      const kept = entriesFor(current.entered, state.surface);
      if (kept.length !== current.entered.length) current.setEntered(kept);
    }
  });
}

/** The editor's one session (one canvas per editor tab, like `canvasStore`). */
export const surfaceSessionStore: SurfaceSessionStore = createSurfaceSessionStore();
