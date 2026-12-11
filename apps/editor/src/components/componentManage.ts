// Managing a local component after it exists, as pure functions of the
// document: which palette items would make a component contain itself, the
// instances an exposed value's removal would reset, and the single op each
// change of the component panel sends (so one ⌘Z undoes it).
import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import {
  findInstances,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
  type ComponentPropDef,
  type NodeId,
  type SetComponentOp,
} from '@linkly/ir';
import { nodeLabel } from '../model/nodeModel';
import {
  collectExposeCandidates,
  preview,
  uniqueName,
  type ExposeCandidate,
} from './componentModel';

/** Nodes reachable from `root`, skipping missing children and repeats (a broken document still ends). */
function treeOf(doc: CanvasDocument, root: NodeId): CanvasNode[] {
  const out: CanvasNode[] = [];
  const seen = new Set<NodeId>();
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = doc.nodes[id];
    if (node === undefined || seen.has(id)) continue;
    seen.add(id);
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
  }
  return out;
}

const localIdOf = (node: CanvasNode): string | undefined =>
  node.component?.source === 'local' ? node.component.id : undefined;

/**
 * True when an instance of `componentId` put inside component `ownerId`'s
 * tree would make `ownerId` contain itself: `componentId` is `ownerId`, or its
 * tree holds an instance of `ownerId`, directly or through other components.
 */
export function wouldContainItself(
  doc: CanvasDocument,
  ownerId: string,
  componentId: string,
): boolean {
  const seen = new Set<string>();
  const stack = [componentId];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === ownerId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const component = doc.components[id];
    if (component === undefined) continue;
    for (const node of treeOf(doc, component.root)) {
      const used = localIdOf(node);
      if (used !== undefined) stack.push(used);
    }
  }
  return false;
}

export const CYCLE_ENTRY_TITLE = '이 컴포넌트 안에 넣을 수 없습니다(자기 자신을 포함하게 됨)';

/** One instance that overrides an exposed value. */
export interface Override {
  id: NodeId;
  /** The page's name, or "<컴포넌트 이름> 원본" for an instance inside a component. */
  place: string;
  /** The instance's layer name. */
  layer: string;
  /** Its value, shortened. */
  value: string;
}

/** Node id → where it sits: a page name, or "<name> 원본". */
function places(doc: CanvasDocument): Map<NodeId, string> {
  const out = new Map<NodeId, string>();
  const add = (root: NodeId, place: string) => {
    for (const node of treeOf(doc, root)) if (!out.has(node.id)) out.set(node.id, place);
  };
  for (const page of Object.values(doc.pages)) add(page.root, page.name);
  for (const component of Object.values(doc.components)) {
    add(component.root, `${component.name} 원본`);
  }
  return out;
}

/**
 * The instances of `componentId` whose props `has` holds for, in document
 * order, each with its value of prop `name`.
 */
export function instancesWith(
  doc: CanvasDocument,
  componentId: string,
  name: string,
  has: (props: Record<string, unknown>) => boolean,
): Override[] {
  const ids = findInstances(doc, componentId).filter((id) => has(doc.nodes[id]?.props ?? {}));
  if (ids.length === 0) return [];
  const where = places(doc);
  return ids.map((id) => {
    const node = doc.nodes[id] as CanvasNode;
    return {
      id,
      place: where.get(id) ?? '',
      layer: nodeLabel(node, doc.components),
      value: preview(node.props[name]),
    };
  });
}

/** The instances of `componentId` that override prop `name`, in document order. */
export const overridesOf = (doc: CanvasDocument, componentId: string, name: string): Override[] =>
  instancesWith(doc, componentId, name, (props) => Object.hasOwn(props, name));

/** How many overrides the confirmation lists before "외 N곳". */
export const OVERRIDE_LIST_MAX = 20;

/** Stops exposing prop `name`; the IR also drops every instance's override of it (and its inverse puts them back). */
export function unexposeOp(component: ComponentDef, name: string): SetComponentOp {
  return {
    t: 'setComponent',
    id: component.id,
    patch: { props: component.props.filter((prop) => prop.name !== name) },
  };
}

/**
 * Renames exposed prop `from` to `to` and moves every instance's override of
 * it to the new key, in one op: the IR drops the old key from the instances
 * (the prop is no longer exposed under it) and `instanceProps` writes the
 * value under the new one; the inverse does both back.
 */
export function renamePropOp(
  doc: CanvasDocument,
  component: ComponentDef,
  from: string,
  to: string,
): SetComponentOp {
  const instanceProps: Record<NodeId, Record<string, unknown>> = {};
  for (const id of findInstances(doc, component.id)) {
    const props = doc.nodes[id]?.props ?? {};
    if (Object.hasOwn(props, from)) instanceProps[id] = { [from]: null, [to]: props[from] };
  }
  return {
    t: 'setComponent',
    id: component.id,
    patch: {
      props: component.props.map((prop) => (prop.name === from ? { ...prop, name: to } : prop)),
    },
    ...(Object.keys(instanceProps).length > 0 && { instanceProps }),
  };
}

/** Adds `added` after the props the component already exposes. */
export function exposeOp(
  component: ComponentDef,
  added: readonly ComponentPropDef[],
): SetComponentOp {
  return {
    t: 'setComponent',
    id: component.id,
    patch: { props: [...component.props, ...added] },
  };
}

/**
 * The values of the component's tree it does not expose yet, as the dialog
 * lists them, each default name changed (2, 3, …) when the component already
 * has a prop by that name.
 */
export function moreExposeCandidates(
  doc: CanvasDocument,
  component: ComponentDef,
  palette: readonly PaletteEntry[] | null,
): ExposeCandidate[] {
  const exposed = new Set(component.props.map((p) => `${p.target.node}:${p.target.field}`));
  const taken = new Set(component.props.map((p) => p.name));
  return collectExposeCandidates(doc, [component.root], palette)
    .filter((candidate) => !exposed.has(`${candidate.node}:${candidate.field}`))
    .map((candidate) => {
      const defaultName = uniqueName(candidate.defaultName, (name) => taken.has(name));
      taken.add(defaultName);
      return { ...candidate, defaultName };
    });
}
