import { describe, expect, it } from 'vitest';
import { createViewStore, effectiveZoom, fitZoom, stepZoom } from './viewStore';

describe('fitZoom', () => {
  it('fits the frame into the visible width minus 64px, never above 100%', () => {
    expect(fitZoom(812, 1440)).toBeCloseTo(0.519, 3);
    expect(fitZoom(2000, 1440)).toBe(1);
  });

  it('is 1 when the visible width is 0 or negative (not measured, as in jsdom)', () => {
    expect(fitZoom(0, 1440)).toBe(1);
    expect(fitZoom(-10, 1440)).toBe(1);
    expect(fitZoom(800, 0)).toBe(1);
  });

  it('never goes to 0 or below for a very narrow view', () => {
    expect(fitZoom(10, 1440)).toBe(0.25);
  });
});

describe('stepZoom and the view store', () => {
  it('steps through 0.25 · 0.5 · 0.75 · 1 · 1.5 · 2 from any zoom', () => {
    expect(stepZoom(0.52, 1)).toBe(0.75);
    expect(stepZoom(0.52, -1)).toBe(0.5);
    expect(stepZoom(1, 1)).toBe(1.5);
  });

  it('stays at the ends', () => {
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.25, -1)).toBe(0.25);
    expect(stepZoom(0.1, -1)).toBe(0.25);
  });

  it('starts fitted, zooms by steps from the fit, resets to 100% and back to fit', () => {
    const view = createViewStore();
    view.getState().setFit(0.52);
    expect(effectiveZoom(view.getState())).toBe(0.52);
    view.getState().zoomIn();
    expect(effectiveZoom(view.getState())).toBe(0.75);
    view.getState().zoomReset();
    expect(view.getState().zoom).toBe(1);
    view.getState().zoomOut();
    expect(view.getState().zoom).toBe(0.75);
    view.getState().zoomFit();
    expect(view.getState().zoom).toBeNull();
    expect(effectiveZoom(view.getState())).toBe(0.52);
  });
});
