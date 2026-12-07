// What editing a component's original needs besides the editor store's
// surface: the instance it was entered from (selected again on the way out)
// and the sentence the banner shows after a delete the IR refused.
import type { NodeId } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { EditorStore } from '../store';

export interface SurfaceSessionState {
  /** The instance double-clicked or Entered to open component `component`. */
  enteredFrom: { component: string; instance: NodeId } | null;
  /** Why the last delete in the original failed; null once something else happens. */
  message: string | null;
  setEnteredFrom(entered: SurfaceSessionState['enteredFrom']): void;
  setMessage(message: string | null): void;
}

export type SurfaceSessionStore = StoreApi<SurfaceSessionState>;

export function createSurfaceSessionStore(): SurfaceSessionStore {
  return createStore<SurfaceSessionState>()((set, get) => ({
    enteredFrom: null,
    message: null,
    setEnteredFrom(enteredFrom) {
      if (get().enteredFrom !== enteredFrom) set({ enteredFrom });
    },
    setMessage(message) {
      if (get().message !== message) set({ message });
    },
  }));
}

/**
 * The message goes away with the next change to the document or the surface.
 * An instance entered from belongs to its component: another surface forgets it.
 * Returns the function that stops it.
 */
export function bindSurfaceSession(session: SurfaceSessionStore, editor: EditorStore): () => void {
  return editor.subscribe((state, previous) => {
    if (state.doc !== previous.doc || state.surface !== previous.surface) {
      session.getState().setMessage(null);
    }
    const { enteredFrom } = session.getState();
    if (
      state.surface !== previous.surface &&
      enteredFrom !== null &&
      state.surface.kind === 'component' &&
      state.surface.id !== enteredFrom.component
    ) {
      session.getState().setEnteredFrom(null);
    }
  });
}

/** The editor's one session (one canvas per editor tab, like `canvasStore`). */
export const surfaceSessionStore: SurfaceSessionStore = createSurfaceSessionStore();
