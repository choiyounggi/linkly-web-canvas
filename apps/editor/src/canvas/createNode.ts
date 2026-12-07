// Nodes the canvas creates: from a palette entry (drop, Enter) and copies of
// existing subtrees (⌘D).
import type { PaletteEntry as RuntimePaletteEntry } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, CanvasNode, Layout, NodeId } from '@linkly/ir';

export type LayoutPreset = 'Frame' | 'Stack' | 'Grid';

/** What a palette item makes: an IR frame preset, or a pack component the runtime offers. */
export type CreatableEntry =
  | { type: 'layout'; name: LayoutPreset }
  | { type: 'pack'; entry: RuntimePaletteEntry }
  | { type: 'local'; componentId: string };

/** The palette item id of a local component of the document. */
export const localEntryId = (componentId: string): string => `local:${componentId}`;
const LOCAL_PREFIX = 'local:';

const PRESET_IDS: Readonly<Record<string, LayoutPreset>> = {
  frame: 'Frame',
  stack: 'Stack',
  grid: 'Grid',
};

/** The palette item id of a pack component, as the runtime palette source names it. */
export const packEntryId = (entry: Pick<RuntimePaletteEntry, 'pack' | 'name'>): string =>
  `${entry.pack}/${entry.name}`;

/**
 * What the palette item `id` creates, or null when nothing can be made from it
 * yet: a pack component the runtime has not offered (the static list before
 * the runtime is ready, or an unknown id), or a local component `components`
 * does not have.
 */
export function resolveCreatableEntry(
  id: string,
  palette: readonly RuntimePaletteEntry[] | null,
  components: CanvasDocument['components'] = {},
): CreatableEntry | null {
  if (id.startsWith(LOCAL_PREFIX)) {
    const componentId = id.slice(LOCAL_PREFIX.length);
    return Object.hasOwn(components, componentId) ? { type: 'local', componentId } : null;
  }
  const preset = PRESET_IDS[id];
  if (preset !== undefined) return { type: 'layout', name: preset };
  const entry = palette?.find((candidate) => packEntryId(candidate) === id);
  return entry === undefined ? null : { type: 'pack', entry };
}

/** A column stack with gap 8, the layout new containers get. */
const COLUMN_STACK: Layout = {
  mode: 'stack',
  direction: 'column',
  gap: 8,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};

const PADDING_16 = { paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16 };

/** The node a palette item drops as. Pack props start at their PropSpec defaults. */
export function createNodeFromPalette(entry: CreatableEntry, newId: NodeId): CanvasNode {
  const base = { id: newId, props: {}, children: [] };
  if (entry.type === 'local') {
    // No overrides yet; the component's root sizes it, as for the instance extraction leaves.
    return {
      ...base,
      kind: 'instance',
      component: { source: 'local', id: entry.componentId },
      layout: { mode: 'none' },
      style: {},
    };
  }
  if (entry.type === 'layout') {
    switch (entry.name) {
      case 'Frame':
        return {
          ...base,
          kind: 'frame',
          layout: { mode: 'free' },
          style: { width: 320, height: 200 },
        };
      case 'Stack':
        return {
          ...base,
          kind: 'frame',
          layout: COLUMN_STACK,
          style: { width: 320, height: 'hug', ...PADDING_16 },
        };
      case 'Grid':
        return {
          ...base,
          kind: 'frame',
          layout: { mode: 'grid', columns: 'repeat(2, 1fr)', rowGap: 8, columnGap: 8 },
          // Not in the plan's table: without padding an empty grid is 0px tall
          // and nothing can be dropped into it.
          style: { width: 320, ...PADDING_16 },
        };
    }
  }
  const { pack, name, props, defaultSize, canHaveChildren } = entry.entry;
  const defaults: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props)) {
    if ('default' in spec && spec.default !== undefined) defaults[key] = spec.default;
  }
  return {
    ...base,
    kind: 'instance',
    component: { source: 'pack', pack, name },
    props: defaults,
    layout: canHaveChildren ? COLUMN_STACK : { mode: 'none' },
    style: { width: defaultSize.width, height: defaultSize.height },
  };
}

/**
 * A deep copy of the subtree at `id` with new ids, root first (the shape an
 * insert op takes). Import positions (`source`) are left out: the copy is not
 * in any file yet. Empty when `id` is not a node.
 */
export function cloneSubtree(doc: CanvasDocument, id: NodeId, newId: () => NodeId): CanvasNode[] {
  const out: CanvasNode[] = [];
  const copy = (sourceId: NodeId): NodeId | null => {
    const node = doc.nodes[sourceId];
    if (node === undefined) return null;
    const nextId = newId();
    const index = out.length;
    out.push(node); // placeholder keeps the root first
    const children = node.children.map(copy).filter((child): child is NodeId => child !== null);
    const clone = structuredClone(node);
    delete clone.source;
    out[index] = { ...clone, id: nextId, children };
    return nextId;
  };
  copy(id);
  return out;
}
