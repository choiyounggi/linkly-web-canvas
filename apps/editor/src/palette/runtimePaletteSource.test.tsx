import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createCanvasStore } from '../canvas/canvasStore';
import { staticPaletteSource } from './paletteSource';
import { createRuntimePaletteSource, useRuntimePaletteSource } from './runtimePaletteSource';

const entry = (name: string, category: string): PaletteEntry => ({
  pack: '@linkly/ui-kit',
  name,
  label: name.toLowerCase(),
  category,
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: {},
});

describe('createRuntimePaletteSource', () => {
  it('lists the layout presets, then the runtime entries in order', () => {
    const source = createRuntimePaletteSource([entry('Button', '기본'), entry('Input', '폼')]);
    expect(source.list()).toEqual([
      { id: 'frame', name: 'Frame', category: '레이아웃' },
      { id: 'stack', name: 'Stack', category: '레이아웃' },
      { id: 'grid', name: 'Grid', category: '레이아웃' },
      { id: '@linkly/ui-kit/Button', name: 'Button', category: '기본' },
      { id: '@linkly/ui-kit/Input', name: 'Input', category: '폼' },
    ]);
  });

  it('names the pack of every entry that is not from the built-in UI kit', () => {
    const source = createRuntimePaletteSource([
      entry('Button', '기본'),
      { ...entry('StatusBadge', 'acme'), pack: 'project' },
      { ...entry('Button', 'MUI'), pack: 'mui' },
    ]);
    expect(source.list().slice(3)).toEqual([
      { id: '@linkly/ui-kit/Button', name: 'Button', category: '기본' },
      { id: 'project/StatusBadge', name: 'StatusBadge', category: 'acme', pack: 'project' },
      { id: 'mui/Button', name: 'Button', category: 'MUI', pack: 'mui' },
    ]);
  });

  it('is the static list before the runtime is ready', () => {
    expect(createRuntimePaletteSource(null)).toBe(staticPaletteSource);
  });

  it('keeps only the layout presets for an empty palette, and hands out copies', () => {
    const source = createRuntimePaletteSource([]);
    const first = source.list();
    expect(first.map((e) => e.id)).toEqual(['frame', 'stack', 'grid']);
    first[0]!.name = 'changed';
    expect(source.list()[0]!.name).toBe('Frame');
  });
});

describe('useRuntimePaletteSource', () => {
  it('gives a new source when the canvas store palette changes', () => {
    const canvas = createCanvasStore();
    const { result } = renderHook(() => useRuntimePaletteSource(canvas));
    expect(result.current).toBe(staticPaletteSource);
    act(() => canvas.setState({ palette: [entry('Card', '레이아웃')] }));
    expect(result.current.list().at(-1)).toEqual({
      id: '@linkly/ui-kit/Card',
      name: 'Card',
      category: '레이아웃',
    });
  });
});
