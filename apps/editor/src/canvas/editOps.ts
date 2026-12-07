// The ops canvas edits make, as pure functions of the document and the
// selection. Nothing here dispatches; canvasCommands.ts and the overlay do.
import {
  textEditProp,
  type PaletteEntry as RuntimePaletteEntry,
} from '@linkly/canvas-runtime/protocol';
import type { Breakpoint, CanvasDocument, CanvasNode, MoveOp, NodeId, Op } from '@linkly/ir';
import { effectiveStyle, isEffectivelyLocked, styleOpAt } from '../model/nodeModel';
import { cloneSubtree } from './createNode';

type GetParent = (id: NodeId) => NodeId | undefined;

/** True when `id` is `ancestor` or lies inside it. */
export function isSelfOrDescendant(id: NodeId, ancestor: NodeId, getParent: GetParent): boolean {
  let current: NodeId | undefined = id;
  for (let steps = 0; current !== undefined && steps < 10_000; steps++) {
    if (current === ancestor) return true;
    current = getParent(current);
  }
  return false;
}

/**
 * The selected nodes an edit may change, in selection order: page roots,
 * locked nodes, unknown ids and nodes inside another selected node are dropped.
 */
export function editableSelection(
  doc: CanvasDocument,
  selected: readonly NodeId[],
  getParent: GetParent,
): NodeId[] {
  const chosen = new Set(selected);
  return selected.filter((id) => {
    if (doc.nodes[id] === undefined || getParent(id) === undefined) return false;
    if (isEffectivelyLocked(doc.nodes, getParent, id)) return false;
    for (let parent = getParent(id); parent !== undefined; parent = getParent(parent)) {
      if (chosen.has(parent)) return false;
    }
    return true;
  });
}

export const deleteOps = (
  doc: CanvasDocument,
  selected: readonly NodeId[],
  getParent: GetParent,
): Op[] => editableSelection(doc, selected, getParent).map((id) => ({ t: 'remove', id }));

/** Children lists as ops change them, so each op's index is right at its turn. */
function childrenTracker(doc: CanvasDocument) {
  const lists = new Map<NodeId, NodeId[]>();
  return (parent: NodeId): NodeId[] => {
    let list = lists.get(parent);
    if (list === undefined) {
      list = [...(doc.nodes[parent]?.children ?? [])];
      lists.set(parent, list);
    }
    return list;
  };
}

const parentLayout = (doc: CanvasDocument, id: NodeId, getParent: GetParent) => {
  const parent = getParent(id);
  return parent === undefined ? undefined : doc.nodes[parent]?.layout;
};

/**
 * ⌘D: a copy of each editable selected subtree right after its original
 * (moved 10px right and down in a free parent). `copies` are the new roots.
 */
export function duplicateOps(
  doc: CanvasDocument,
  selected: readonly NodeId[],
  getParent: GetParent,
  breakpoint: Breakpoint,
  newId: () => NodeId,
): { ops: Op[]; copies: NodeId[] } {
  const children = childrenTracker(doc);
  const ops: Op[] = [];
  const copies: NodeId[] = [];
  for (const id of editableSelection(doc, selected, getParent)) {
    const parent = getParent(id) as NodeId;
    const nodes = cloneSubtree(doc, id, newId);
    const root = nodes[0];
    if (root === undefined) continue;
    if (parentLayout(doc, id, getParent)?.mode === 'free') {
      const at = effectiveStyle(doc.nodes[id] as CanvasNode, breakpoint);
      const moved = { x: (at.x ?? 0) + 10, y: (at.y ?? 0) + 10 };
      nodes[0] =
        breakpoint === 'desktop'
          ? { ...root, style: { ...root.style, ...moved } }
          : {
              ...root,
              responsive: {
                ...root.responsive,
                [breakpoint]: { ...root.responsive?.[breakpoint], ...moved },
              },
            };
    }
    const list = children(parent);
    const index = list.indexOf(id) + 1;
    list.splice(index, 0, root.id);
    ops.push({ t: 'insert', parent, index, nodes });
    copies.push(root.id);
  }
  return { ops, copies };
}

export type ArrowKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

/**
 * Arrow keys. Free parent: x or y by `step`. Stack parent: an arrow along the
 * main axis moves the nodes one place in their parent; nothing moves when one
 * of them is already at that end. Other parents: nothing.
 */
export function nudgeOps(
  doc: CanvasDocument,
  selected: readonly NodeId[],
  getParent: GetParent,
  breakpoint: Breakpoint,
  key: ArrowKey,
  step: number,
): Op[] {
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  const ops: Op[] = [];
  const stackGroups = new Map<NodeId, NodeId[]>();
  for (const id of editableSelection(doc, selected, getParent)) {
    const parent = getParent(id) as NodeId;
    const layout = doc.nodes[parent]?.layout;
    if (layout?.mode === 'free') {
      const at = effectiveStyle(doc.nodes[id] as CanvasNode, breakpoint);
      const patch = horizontal
        ? { x: (at.x ?? 0) + sign * step }
        : { y: (at.y ?? 0) + sign * step };
      ops.push(styleOpAt(id, breakpoint, patch));
    } else if (layout?.mode === 'stack' && (layout.direction === 'row') === horizontal) {
      stackGroups.set(parent, [...(stackGroups.get(parent) ?? []), id]);
    }
  }
  for (const [parent, ids] of stackGroups) {
    const list = doc.nodes[parent]?.children ?? [];
    const indexes = ids.map((id) => list.indexOf(id)).sort((a, b) => a - b);
    const blocked = sign < 0 ? indexes[0] === 0 : indexes.at(-1) === list.length - 1;
    if (blocked) continue;
    // Up/left: lowest first; down/right: highest first, so no move undoes another.
    const ordered = sign < 0 ? indexes : [...indexes].reverse();
    for (const index of ordered) {
      ops.push({ t: 'move', id: list[index] as NodeId, parent, index: index + sign });
    }
  }
  return ops;
}

/**
 * Moves `ids` (siblings, in their order) into `target` so they sit together
 * where an insertion index computed on target's current children points.
 * Locked ids are left out; no op when the target is one of them or inside
 * one, and ops that would leave a node where it is are dropped.
 */
export function moveOps(
  doc: CanvasDocument,
  ids: readonly NodeId[],
  target: NodeId,
  insertionIndex: number,
  getParent: GetParent,
): MoveOp[] {
  const movable = ids.filter(
    (id) => doc.nodes[id] !== undefined && !isEffectivelyLocked(doc.nodes, getParent, id),
  );
  if (doc.nodes[target] === undefined) return [];
  if (movable.some((id) => isSelfOrDescendant(target, id, getParent))) return [];
  const moving = new Set(movable);
  const targetChildren = doc.nodes[target]?.children ?? [];
  // The first child at or after the insertion point that stays: the copies go before it.
  const anchor = targetChildren.slice(insertionIndex).find((id) => !moving.has(id)) ?? null;
  const children = childrenTracker(doc);
  const ops: MoveOp[] = [];
  let previous: NodeId | null = null;
  for (const id of movable) {
    const from = getParent(id) as NodeId;
    const fromList = children(from);
    const fromIndex = fromList.indexOf(id);
    fromList.splice(fromIndex, 1);
    const toList = children(target);
    const index =
      previous !== null
        ? toList.indexOf(previous) + 1
        : anchor !== null
          ? toList.indexOf(anchor)
          : toList.length;
    toList.splice(index, 0, id);
    if (from !== target || index !== fromIndex) ops.push({ t: 'move', id, parent: target, index });
    previous = id;
  }
  return ops;
}

export type TextEditTarget = { type: 'text' } | { type: 'prop'; prop: string };

/**
 * What in-place editing changes on `node`: a text node's text, or a pack
 * component's `text` / `label` prop when it holds plain text. Null otherwise.
 */
export function textEditTarget(
  node: CanvasNode,
  palette: readonly RuntimePaletteEntry[] | null,
): TextEditTarget | null {
  if (node.kind === 'text') return { type: 'text' };
  if (node.kind !== 'instance' || node.component?.source !== 'pack') return null;
  const { pack, name } = node.component;
  const entry = palette?.find((candidate) => candidate.pack === pack && candidate.name === name);
  const prop = entry === undefined ? null : textEditProp(entry.props);
  if (prop === null) return null;
  const value = node.props[prop];
  return value === undefined || typeof value === 'string' ? { type: 'prop', prop } : null;
}

/** The op that keeps an in-place edit, or null when it changes nothing or cannot apply. */
export function textEditOp(
  doc: CanvasDocument,
  palette: readonly RuntimePaletteEntry[] | null,
  id: NodeId,
  text: string,
): Op | null {
  const node = doc.nodes[id];
  if (node === undefined) return null;
  const target = textEditTarget(node, palette);
  if (target === null) return null;
  if (target.type === 'text') {
    return (node.text ?? '') === text ? null : { t: 'setText', id, text };
  }
  const shown = node.props[target.prop] ?? defaultText(node, palette, target.prop);
  return shown === text ? null : { t: 'setProps', id, patch: { [target.prop]: text } };
}

function defaultText(
  node: CanvasNode,
  palette: readonly RuntimePaletteEntry[] | null,
  prop: string,
): string {
  if (node.component?.source !== 'pack') return '';
  const { pack, name } = node.component;
  const spec = palette?.find((e) => e.pack === pack && e.name === name)?.props[prop];
  return spec?.type === 'text' ? (spec.default ?? '') : '';
}

/**
 * What Escape selects: the primary selection's parent, or nothing when that
 * parent is a page root (or nothing is selected). `selectableRoot` (the root of
 * a component's original) is selected on the way up, then nothing.
 */
export function escapeSelection(
  selected: readonly NodeId[],
  getParent: GetParent,
  selectableRoot: NodeId | null = null,
): NodeId[] {
  const primary = selected.at(-1);
  if (primary === undefined) return [];
  const parent = getParent(primary);
  if (parent !== undefined && parent === selectableRoot) return [parent];
  if (parent === undefined || getParent(parent) === undefined) return [];
  return [parent];
}
