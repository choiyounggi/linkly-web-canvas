import type { CanvasNode, Layout } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { frame } from '../store/testDocument';
import {
  effectiveLayout,
  isOutsideFreeParent,
  layoutOpAt,
  lowerLayout,
  parentLayoutAt,
} from './nodeModel';

const ROW: Layout = {
  mode: 'stack',
  direction: 'row',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};
const COLUMN: Layout = { ...ROW, direction: 'column' };
const GRID: Layout = { mode: 'grid', columns: '1fr', rowGap: 0, columnGap: 0 };
const FREE: Layout = { mode: 'free' };

const withLayers = (layers: CanvasNode['responsiveLayout']): CanvasNode =>
  frame('n', { layout: ROW, ...(layers !== undefined && { responsiveLayout: layers }) });

describe('effectiveLayout / lowerLayout', () => {
  it('desktop and tablet fall back to the base, mobile to tablet then the base', () => {
    const node = withLayers({ tablet: GRID });
    expect(effectiveLayout(node, 'desktop')).toBe(ROW);
    expect(effectiveLayout(node, 'tablet')).toBe(GRID);
    expect(effectiveLayout(node, 'mobile')).toBe(GRID);
    expect(lowerLayout(node, 'desktop')).toBe(ROW);
    expect(lowerLayout(node, 'tablet')).toBe(ROW);
    expect(lowerLayout(node, 'mobile')).toBe(GRID);
  });

  it('without any layer every breakpoint shows the base', () => {
    const node = withLayers(undefined);
    for (const bp of ['desktop', 'tablet', 'mobile'] as const) {
      expect(effectiveLayout(node, bp)).toBe(ROW);
      expect(lowerLayout(node, bp)).toBe(ROW);
    }
  });
});

describe('layoutOpAt', () => {
  it('desktop sets the base layout', () => {
    expect(layoutOpAt('n', 'desktop', COLUMN, withLayers(undefined))).toEqual({
      t: 'setLayout',
      id: 'n',
      layout: COLUMN,
    });
  });

  it('mobile writes its layer when the layout differs from the one below', () => {
    expect(layoutOpAt('n', 'mobile', COLUMN, withLayers(undefined))).toEqual({
      t: 'setLayout',
      id: 'n',
      bp: 'mobile',
      layout: COLUMN,
    });
  });

  it('removes the layer (null) when the layout equals the one below', () => {
    expect(layoutOpAt('n', 'mobile', { ...ROW }, withLayers({ mobile: COLUMN }))).toEqual({
      t: 'setLayout',
      id: 'n',
      bp: 'mobile',
      layout: null,
    });
    // Below mobile is the tablet layer when there is one.
    expect(layoutOpAt('n', 'mobile', { ...GRID }, withLayers({ tablet: GRID }))).toEqual({
      t: 'setLayout',
      id: 'n',
      bp: 'mobile',
      layout: null,
    });
    expect(layoutOpAt('n', 'tablet', { ...ROW }, withLayers({ tablet: GRID }))).toEqual({
      t: 'setLayout',
      id: 'n',
      bp: 'tablet',
      layout: null,
    });
  });
});

describe('parentLayoutAt / isOutsideFreeParent', () => {
  const nodes = {
    p: frame('p', { layout: ROW, responsiveLayout: { mobile: FREE }, children: ['c'] }),
    c: frame('c'),
    root: frame('root', { children: ['p'] }),
  };
  const getParent = (id: string) => ({ c: 'p', p: 'root' })[id];
  const inside = {
    p: { x: 0, y: 0, width: 100, height: 100 },
    c: { x: 10, y: 10, width: 50, height: 50 },
  };
  const outside = { ...inside, c: { x: 80, y: 10, width: 50, height: 50 } };

  it('reads the parent layout at the breakpoint; a root has none', () => {
    expect(parentLayoutAt(nodes, getParent, 'c', 'desktop')).toBe(ROW);
    expect(parentLayoutAt(nodes, getParent, 'c', 'mobile')).toBe(FREE);
    expect(parentLayoutAt(nodes, getParent, 'root', 'mobile')).toBeUndefined();
  });

  it('is outside only where the parent is free and the box sticks out', () => {
    expect(isOutsideFreeParent(nodes, getParent, outside, 'c', 'mobile')).toBe(true);
    expect(isOutsideFreeParent(nodes, getParent, inside, 'c', 'mobile')).toBe(false);
    // The parent is a stack on desktop and tablet: no warning there.
    expect(isOutsideFreeParent(nodes, getParent, outside, 'c', 'desktop')).toBe(false);
    expect(isOutsideFreeParent(nodes, getParent, outside, 'c', 'tablet')).toBe(false);
  });

  it('allows half a pixel and needs both boxes drawn', () => {
    const edge = { ...inside, c: { x: 50.4, y: 0, width: 50, height: 100 } };
    expect(isOutsideFreeParent(nodes, getParent, edge, 'c', 'mobile')).toBe(false);
    const over = { ...inside, c: { x: 50.6, y: 0, width: 50, height: 100 } };
    expect(isOutsideFreeParent(nodes, getParent, over, 'c', 'mobile')).toBe(true);
    expect(isOutsideFreeParent(nodes, getParent, {}, 'c', 'mobile')).toBe(false);
    expect(isOutsideFreeParent(nodes, getParent, { c: outside.c }, 'c', 'mobile')).toBe(false);
    expect(isOutsideFreeParent(nodes, getParent, outside, 'root', 'mobile')).toBe(false);
  });
});
