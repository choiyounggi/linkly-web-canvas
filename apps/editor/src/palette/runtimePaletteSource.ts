import type { PaletteEntry as RuntimePaletteEntry } from '@linkly/canvas-runtime/protocol';
import { BUILTIN_PACK_ID } from '@linkly/ir';
import { useMemo } from 'react';
import { useStore } from 'zustand';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { staticPaletteSource, type PaletteEntry, type PaletteSource } from './paletteSource';

/** Frame, Stack and Grid are IR frames, not pack components: the runtime does not list them. */
const LAYOUT_PRESETS: readonly PaletteEntry[] = staticPaletteSource
  .list()
  .filter((entry) => ['frame', 'stack', 'grid'].includes(entry.id));

/**
 * The palette the canvas runtime announced in `ready`: the layout presets,
 * then every pack component in registry order. Until the runtime is ready
 * (null), the static list.
 */
export function createRuntimePaletteSource(
  palette: readonly RuntimePaletteEntry[] | null,
): PaletteSource {
  if (palette === null) return staticPaletteSource;
  const entries: PaletteEntry[] = [
    ...LAYOUT_PRESETS,
    ...palette.map((entry) => ({
      id: `${entry.pack}/${entry.name}`,
      name: entry.name,
      category: entry.category,
      ...(entry.pack !== BUILTIN_PACK_ID && { pack: entry.pack }),
    })),
  ];
  return { list: () => entries.map((entry) => ({ ...entry })) };
}

/** A PaletteSource that changes (a new object) when the runtime's palette does. */
export function useRuntimePaletteSource(
  canvasStore: CanvasStore = defaultCanvasStore,
): PaletteSource {
  const palette = useStore(canvasStore, (state) => state.palette);
  return useMemo(() => createRuntimePaletteSource(palette), [palette]);
}
