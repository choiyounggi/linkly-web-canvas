// Reading nodes the way the editor panels need them. The canvas overlay
// (T1.9), the property panel (T1.10) and the layer panel (T1.11) share these so
// they agree on what is locked, what a node is called and where a style edit goes.
import {
  layoutAt,
  type Breakpoint,
  type CanvasDocument,
  type CanvasNode,
  type InteractionState,
  type Layout,
  type NodeId,
  type Patch,
  type SetLayoutOp,
  type SetStyleOp,
  type Style,
} from '@linkly/ir';
import { sameValue } from '../inspector/parse';

type Nodes = Readonly<Record<NodeId, CanvasNode>>;
type GetParent = (id: NodeId) => NodeId | undefined;

/** True when the node or any ancestor has `meta[flag]`. Unknown ids are false. */
function inherited(
  flag: 'locked' | 'hidden',
  nodes: Nodes,
  getParent: GetParent,
  id: NodeId,
): boolean {
  let current: NodeId | undefined = id;
  // A document with a parent cycle is invalid; the bound keeps a bad one from hanging the UI.
  for (let steps = Object.keys(nodes).length; current !== undefined && steps >= 0; steps--) {
    const node: CanvasNode | undefined = nodes[current];
    if (node === undefined) return false;
    if (node.meta?.[flag] === true) return true;
    current = getParent(current);
  }
  return false;
}

/** Locked on the canvas: the node or an ancestor is locked. */
export const isEffectivelyLocked = (nodes: Nodes, getParent: GetParent, id: NodeId): boolean =>
  inherited('locked', nodes, getParent, id);

/** Not drawn: the node or an ancestor is hidden. */
export const isEffectivelyHidden = (nodes: Nodes, getParent: GetParent, id: NodeId): boolean =>
  inherited('hidden', nodes, getParent, id);

/**
 * The style the node has at `breakpoint`, the same cascade the style compiler
 * emits: tablet adds the tablet layer, mobile adds tablet then mobile.
 */
export function effectiveStyle(node: CanvasNode, breakpoint: Breakpoint): Style {
  if (breakpoint === 'desktop') return node.style;
  const tablet = node.responsive?.tablet;
  const mobile = breakpoint === 'mobile' ? node.responsive?.mobile : undefined;
  return { ...node.style, ...tablet, ...mobile };
}

/** A style edit made while viewing `breakpoint`: desktop edits the base style, others their layer. */
export function styleOpAt(id: NodeId, breakpoint: Breakpoint, patch: Patch<Style>): SetStyleOp {
  return breakpoint === 'desktop'
    ? { t: 'setStyle', id, patch }
    : { t: 'setStyle', id, bp: breakpoint, patch };
}

/** The layout the node uses at `breakpoint`: mobile falls back to tablet, tablet to the base. */
export const effectiveLayout = (node: CanvasNode, breakpoint: Breakpoint): Layout =>
  layoutAt(node, breakpoint);

/**
 * What `breakpoint` shows without a layout layer of its own: the base layout
 * on desktop and tablet, the tablet layer (else the base) on mobile.
 */
export const lowerLayout = (node: CanvasNode, breakpoint: Breakpoint): Layout =>
  breakpoint === 'mobile' ? (node.responsiveLayout?.tablet ?? node.layout) : node.layout;

/**
 * A layout edit made while viewing `breakpoint`: desktop sets the base layout;
 * tablet and mobile set their layer, or remove it when `layout` equals what
 * the breakpoint would show without it.
 */
export function layoutOpAt(
  id: NodeId,
  breakpoint: Breakpoint,
  layout: Layout,
  node: CanvasNode,
): SetLayoutOp {
  if (breakpoint === 'desktop') return { t: 'setLayout', id, layout };
  const same = sameValue(layout, lowerLayout(node, breakpoint));
  return { t: 'setLayout', id, bp: breakpoint, layout: same ? null : layout };
}

/** The layout of `id`'s parent at `breakpoint`; undefined for a root or an unknown id. */
export function parentLayoutAt(
  nodes: Nodes,
  getParent: GetParent,
  id: NodeId,
  breakpoint: Breakpoint,
): Layout | undefined {
  const parentId = getParent(id);
  const parent = parentId === undefined ? undefined : nodes[parentId];
  return parent === undefined ? undefined : layoutAt(parent, breakpoint);
}

type Box = { x: number; y: number; width: number; height: number };

/** How far (CSS px) a node may stick out of its parent before it counts as outside. */
const OUTSIDE_TOLERANCE = 0.5;

/**
 * True when `id`'s parent places it freely at `breakpoint` and the drawn box
 * of `id` reaches more than half a pixel outside the parent's. False while
 * either box is not drawn yet or the parent is not free there.
 */
export function isOutsideFreeParent(
  nodes: Nodes,
  getParent: GetParent,
  rects: Readonly<Record<NodeId, Box>>,
  id: NodeId,
  breakpoint: Breakpoint,
): boolean {
  if (parentLayoutAt(nodes, getParent, id, breakpoint)?.mode !== 'free') return false;
  const parentId = getParent(id) as NodeId;
  const box = rects[id];
  const frame = rects[parentId];
  if (box === undefined || frame === undefined) return false;
  return (
    box.x < frame.x - OUTSIDE_TOLERANCE ||
    box.y < frame.y - OUTSIDE_TOLERANCE ||
    box.x + box.width > frame.x + frame.width + OUTSIDE_TOLERANCE ||
    box.y + box.height > frame.y + frame.height + OUTSIDE_TOLERANCE
  );
}

/**
 * The style the node shows in `state` (states are desktop-only): the base
 * style with that state's layer on top, the same cascade the style compiler emits.
 */
export const stateStyle = (node: CanvasNode, state: InteractionState): Style => ({
  ...node.style,
  ...node.states?.[state],
});

/** A style edit made on a state tab: it goes into that state's layer. */
export const stateStyleOp = (
  id: NodeId,
  state: InteractionState,
  patch: Patch<Style>,
): SetStyleOp => ({
  t: 'setStyle',
  id,
  state,
  patch,
});

const TEXT_LABEL_MAX = 24;

const FRAME_LABEL: Record<CanvasNode['layout']['mode'], string> = {
  stack: 'Stack',
  grid: 'Grid',
  free: 'Frame',
  none: 'Frame',
};

/**
 * What the layer panel and the property panel call a node: its own name, or
 * else a name from what it is (component name, the start of its text, its layout).
 * A local instance is called by its component's name when `components` has it.
 */
export function nodeLabel(node: CanvasNode, components?: CanvasDocument['components']): string {
  const name = node.meta?.name?.trim();
  if (name) return name;
  switch (node.kind) {
    case 'instance':
      if (node.component === undefined) return 'Instance';
      if (node.component.source === 'pack') return node.component.name;
      return components?.[node.component.id]?.name ?? node.component.id;
    case 'text': {
      const text = (node.text ?? '').replace(/\s+/g, ' ').trim();
      if (text === '') return 'Text';
      const chars = [...text];
      return chars.length > TEXT_LABEL_MAX ? `${chars.slice(0, TEXT_LABEL_MAX).join('')}…` : text;
    }
    case 'image':
      return 'Image';
    case 'element':
      return node.tag ? `<${node.tag}>` : 'Element';
    case 'code-island':
      return 'Code';
    case 'frame':
      return FRAME_LABEL[node.layout.mode];
  }
}
