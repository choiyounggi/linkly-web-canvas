// What the canvas runtime iframe last told the editor: whether it is up, the
// palette it offers, and where every node is drawn. The overlay (T1.9) draws
// selection boxes and handles from `rects`.
import type { NodeId } from '@linkly/ir';
import type { PaletteEntry, Rect, RuntimeMessage } from '@linkly/canvas-runtime/protocol';
import type { ComponentPack } from '@linkly/registry';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** connecting: iframe loading; ready: `ready` arrived; failed: see `RuntimeFailure`. */
export type RuntimeStatus = 'connecting' | 'ready' | 'failed';

/**
 * Why the status is 'failed'. timeout: `ready` did not come in time.
 * navigated: the iframe loaded a second page (a link, a script), so it is no
 * longer the runtime. rejectedLoad: the runtime refused the document.
 */
export type RuntimeFailure = 'timeout' | 'navigated' | 'rejectedLoad';

export type RuntimeError = Omit<
  Extract<RuntimeMessage, { type: 'error' }>,
  'channel' | 'v' | 'nonce' | 'type'
>;

/**
 * One pinned pack on its way into the canvas. loading: its files are being
 * fetched or the runtime is loading it. failed: `message` says why, as the
 * user reads it ("파일이 고정된 해시와 다릅니다").
 */
export interface PackLoadState {
  state: 'loading' | 'loaded' | 'failed';
  message?: string;
}

export interface CanvasState {
  status: RuntimeStatus;
  /** Set while status is 'failed'. */
  failure: RuntimeFailure | null;
  /** Null until the runtime is ready. */
  palette: readonly PaletteEntry[] | null;
  rects: Readonly<Record<NodeId, Rect>>;
  /** The docVersion the latest rects were measured at. */
  rectsVersion: number;
  /** Height of the drawn page in CSS px; 0 before the first report. */
  contentHeight: number;
  lastError: RuntimeError | null;
  /** Every pack the document pins (ui-kit aside), by id. */
  packs: Readonly<Record<string, PackLoadState>>;
  /** pack.json of each pack the runtime loaded, in document order: the code generator registers these. */
  loadedPackData: readonly ComponentPack<null>[];
}

export type CanvasStore = StoreApi<CanvasState>;

export const initialCanvasState = (): CanvasState => ({
  status: 'connecting',
  failure: null,
  palette: null,
  rects: {},
  rectsVersion: 0,
  contentHeight: 0,
  lastError: null,
  packs: {},
  loadedPackData: [],
});

/**
 * True while a pack the canvas is bringing in has no loaded pack.json yet (the
 * first load, or a re-pin to another build): the code generator would not
 * know its components. A failed pack, or one the canvas has not started on
 * (runtime not ready), is not loading.
 */
export const packDataLoading = (state: Pick<CanvasState, 'packs' | 'loadedPackData'>): boolean =>
  Object.entries(state.packs).some(
    ([id, pack]) => pack.state !== 'failed' && !state.loadedPackData.some((data) => data.id === id),
  );

export function createCanvasStore(): CanvasStore {
  return createStore<CanvasState>()(initialCanvasState);
}

/**
 * The editor's one canvas store. A module-level store (unlike the editor
 * store) because the palette in the left panel reads it too, and there is one
 * canvas iframe per page.
 */
export const canvasStore: CanvasStore = createCanvasStore();

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // For e2e tests only, like window.__linklyStore. Dropped from production builds.
  (window as Window & { __linklyCanvasStore?: CanvasStore }).__linklyCanvasStore = canvasStore;
}
