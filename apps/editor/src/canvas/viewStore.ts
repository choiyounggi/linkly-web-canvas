// How the canvas is shown (zoom). UI state, not part of the document or undo.
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
/** Room left beside the frame when it is fitted to the visible width. */
export const FIT_MARGIN = 64;

/**
 * Zoom that fits a frame `frameWidth` wide into `visibleWidth`, never above
 * 100%. An unmeasured (0) or tiny visible width gives 100% and the smallest step.
 */
export function fitZoom(visibleWidth: number, frameWidth: number): number {
  if (visibleWidth <= 0 || frameWidth <= 0) return 1;
  return Math.min(1, Math.max(ZOOM_STEPS[0], (visibleWidth - FIT_MARGIN) / frameWidth));
}

/** The next step above (+1) or below (−1) `zoom`; stays at the last step. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const epsilon = 1e-6;
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + epsilon) ?? ZOOM_STEPS.at(-1)!;
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - epsilon) ?? ZOOM_STEPS[0];
}

export interface ViewState {
  /** null: fit to the visible width. */
  zoom: number | null;
  /** The fit zoom for the current frame and visible width (CanvasArea measures it). */
  fit: number;
  setFit(fit: number): void;
  zoomIn(): void;
  zoomOut(): void;
  /** 100%. */
  zoomReset(): void;
  zoomFit(): void;
}

export type ViewStore = StoreApi<ViewState>;

export const effectiveZoom = (state: Pick<ViewState, 'zoom' | 'fit'>): number =>
  state.zoom ?? state.fit;

export function createViewStore(): ViewStore {
  return createStore<ViewState>()((set, get) => ({
    zoom: null,
    fit: 1,
    setFit(fit) {
      if (get().fit !== fit) set({ fit });
    },
    zoomIn() {
      set({ zoom: stepZoom(effectiveZoom(get()), 1) });
    },
    zoomOut() {
      set({ zoom: stepZoom(effectiveZoom(get()), -1) });
    },
    zoomReset() {
      set({ zoom: 1 });
    },
    zoomFit() {
      set({ zoom: null });
    },
  }));
}

/** The editor's one canvas view (one canvas per editor tab, like canvasStore). */
export const viewStore: ViewStore = createViewStore();

export function useView<T>(selector: (state: ViewState) => T, store: ViewStore = viewStore): T {
  return useStore(store, selector);
}
