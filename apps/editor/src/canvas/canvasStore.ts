// What the canvas runtime iframe last told the editor: whether it is up, the
// palette it offers, and where every node is drawn. The overlay (T1.9) draws
// selection boxes and handles from `rects`.
import type { NodeId } from '@linkly/ir';
import type { PaletteEntry, Rect, RuntimeMessage } from '@linkly/canvas-runtime/protocol';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** connecting: iframe loading; ready: `ready` arrived; failed: it did not arrive in time. */
export type RuntimeStatus = 'connecting' | 'ready' | 'failed';

export type RuntimeError = Omit<
  Extract<RuntimeMessage, { type: 'error' }>,
  'channel' | 'v' | 'type'
>;

export interface CanvasState {
  status: RuntimeStatus;
  /** Null until the runtime is ready. */
  palette: readonly PaletteEntry[] | null;
  rects: Readonly<Record<NodeId, Rect>>;
  /** The docVersion the latest rects were measured at. */
  rectsVersion: number;
  /** Height of the drawn page in CSS px; 0 before the first report. */
  contentHeight: number;
  lastError: RuntimeError | null;
}

export type CanvasStore = StoreApi<CanvasState>;

export const initialCanvasState = (): CanvasState => ({
  status: 'connecting',
  palette: null,
  rects: {},
  rectsVersion: 0,
  contentHeight: 0,
  lastError: null,
});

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
