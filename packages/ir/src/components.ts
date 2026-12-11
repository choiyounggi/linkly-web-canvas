// Local components: instance lookup, cycle detection, override resolution and
// the checks the component ops share. Everything here reads; nothing mutates.
import { findParent, lookup } from './document';
import { OpError } from './errors';
import { styleFields } from './schema';
import type {
  CanvasDocument,
  CanvasNode,
  ComponentDef,
  NodeId,
  PropField,
  StyleKey,
  VariantDef,
} from './types';
import { chosenOption, variantStyleOf } from './variants';

/** A component name is PascalCase: it becomes a React component name in generated code. */
export const isComponentName = (name: string): boolean => /^[A-Z][A-Za-z0-9]*$/.test(name);

/**
 * The component that already has `name`, compared without case (each name is
 * a `src/components/<Name>/` folder, and macOS and Windows fold case), other
 * than component `exceptId`.
 */
export const componentNamedLike = (
  doc: CanvasDocument,
  name: string,
  exceptId?: string,
): ComponentDef | undefined => {
  const folded = name.toLowerCase();
  return Object.values(doc.components).find(
    (component) => component.id !== exceptId && component.name.toLowerCase() === folded,
  );
};

/** The local component id `node` is an instance of, if any. */
export const localComponentOf = (node: CanvasNode): string | undefined =>
  node.component?.source === 'local' ? node.component.id : undefined;

/**
 * Nodes reachable from `root` in pre-order, skipping missing children and
 * repeats, so it terminates on a broken document.
 */
export function walk(nodes: Record<NodeId, CanvasNode>, root: NodeId): CanvasNode[] {
  const out: CanvasNode[] = [];
  const seen = new Set<NodeId>();
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = lookup(nodes, id);
    if (node === undefined || seen.has(id)) continue;
    seen.add(id);
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
  }
  return out;
}

/**
 * Ids of every instance of local component `componentId`, in document order:
 * page trees (in `doc.pages` order) then component trees, each in pre-order.
 */
export function findInstances(doc: CanvasDocument, componentId: string): NodeId[] {
  const roots = [
    ...Object.values(doc.pages).map((page) => page.root),
    ...Object.values(doc.components).map((component) => component.root),
  ];
  const out: NodeId[] = [];
  for (const root of roots) {
    for (const node of walk(doc.nodes, root)) {
      if (localComponentOf(node) === componentId) out.push(node.id);
    }
  }
  return out;
}

/** Component id → the local components its tree has instances of. */
function componentGraph(doc: CanvasDocument): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const [id, component] of Object.entries(doc.components)) {
    const uses = new Set<string>();
    for (const node of walk(doc.nodes, component.root)) {
      const used = localComponentOf(node);
      if (used !== undefined) uses.add(used);
    }
    graph.set(id, uses);
  }
  return graph;
}

/**
 * Every cycle among local components, each as a path that starts and ends
 * with the same component id (['a', 'b', 'a']; a self-loop is ['a', 'a']).
 * Empty when there is none.
 */
export function findComponentCycles(doc: CanvasDocument): string[][] {
  const graph = componentGraph(doc);
  const cycles: string[][] = [];
  const colour = new Map<string, 'grey' | 'black'>();
  const path: string[] = [];
  const visit = (id: string): void => {
    colour.set(id, 'grey');
    path.push(id);
    for (const next of graph.get(id) ?? []) {
      if (!graph.has(next)) continue;
      const state = colour.get(next);
      if (state === 'grey') cycles.push([...path.slice(path.indexOf(next)), next]);
      else if (state === undefined) visit(next);
    }
    path.pop();
    colour.set(id, 'black');
  };
  for (const id of graph.keys()) if (!colour.has(id)) visit(id);
  return cycles;
}

/**
 * The id of the local component whose tree holds `id`, or undefined when the
 * node sits in a page (or is detached). Walks up through findParent until it
 * meets a page or component root, so a page root costs no scan at all.
 */
export function ownerComponent(doc: CanvasDocument, id: NodeId): string | undefined {
  const owners = new Map<NodeId, string | undefined>();
  for (const page of Object.values(doc.pages)) owners.set(page.root, undefined);
  for (const component of Object.values(doc.components)) owners.set(component.root, component.id);
  const seen = new Set<NodeId>();
  for (let current: NodeId | undefined = id; current !== undefined;) {
    if (owners.has(current)) return owners.get(current);
    if (seen.has(current)) return undefined;
    seen.add(current);
    current = findParent(doc, current);
  }
  return undefined;
}

/**
 * Throws COMPONENT_CYCLE when the instances in `added`, now inside component
 * `owner`'s tree in `next`, lead back to `owner`: starting from the components
 * they are instances of, it follows the instances in each visited component's
 * tree. Only the paths the new nodes open are walked, so a page insert never
 * gets here and an unrelated cycle elsewhere in the document is not reported.
 */
export function checkNoNewCycle(
  next: CanvasDocument,
  owner: string,
  added: readonly CanvasNode[],
): void {
  const stack: { id: string; path: string[] }[] = [];
  for (const node of added) {
    const used = localComponentOf(node);
    if (used !== undefined) stack.push({ id: used, path: [owner, used] });
  }
  const visited = new Set<string>();
  while (stack.length > 0) {
    const { id, path } = stack.pop() as { id: string; path: string[] };
    if (id === owner) {
      throw new OpError('COMPONENT_CYCLE', `component cycle: ${path.join(' → ')}`);
    }
    if (visited.has(id)) continue;
    visited.add(id);
    const component = lookup(next.components, id);
    if (component === undefined) continue;
    for (const node of walk(next.nodes, component.root)) {
      const used = localComponentOf(node);
      if (used !== undefined) stack.push({ id: used, path: [...path, used] });
    }
  }
}

/** True when any node in `nodes` is a local instance. */
export const hasLocalInstance = (nodes: readonly CanvasNode[]): boolean =>
  nodes.some((node) => localComponentOf(node) !== undefined);

const isStyleKey = (key: string): key is StyleKey => Object.hasOwn(styleFields, key);

/**
 * Whether `field` names a value `node` can carry: text only on a text node,
 * and props.* not on a local instance (its props are overrides of its own
 * component, so a value written there would be an unexposed override).
 */
export function fieldFits(node: CanvasNode, field: PropField): boolean {
  if (field === 'text') return node.kind === 'text';
  if (field.startsWith('style.')) return isStyleKey(field.slice(6));
  return field.startsWith('props.') && field.length > 6 && localComponentOf(node) === undefined;
}

/**
 * `node` with `field` set to `value`, or `node` itself when the value does
 * not fit (a non-string text, a style value its schema rejects).
 */
export function withField(node: CanvasNode, field: PropField, value: unknown): CanvasNode {
  if (field === 'text') {
    return node.kind === 'text' && typeof value === 'string' ? { ...node, text: value } : node;
  }
  if (field.startsWith('style.')) {
    const key = field.slice(6);
    if (!isStyleKey(key) || !styleFields[key].safeParse(value).success) return node;
    return { ...node, style: { ...node.style, [key]: value } };
  }
  return { ...node, props: { ...node.props, [field.slice(6)]: value } };
}

export interface ResolvedInstance {
  /** The component tree with the instance's overrides applied, by original id. */
  nodes: Record<NodeId, CanvasNode>;
  root: NodeId;
}

/**
 * The component tree of local instance `instanceId` with the instance's
 * overridden values applied to their targets. Ids are the component's own
 * node ids; nodes without an override are the document's objects, so treat
 * the result as read-only. Values the instance did not override are the
 * component's, so editing the component shows up here. A node's style is
 * its base style, then the variant style of each axis's chosen option (the
 * instance's value, else the axis default) in axis order, then the
 * instance's style overrides; `variantStyles` stays on the node. The
 * instance's own style (its placement) is not merged in. An override whose
 * prop is not exposed, whose target is gone, or whose value does not fit is
 * ignored, and so is a variant value that is not an option of its axis.
 * Throws NODE_NOT_FOUND for an unknown id and INVALID_OP when the node is not
 * an instance of an existing local component.
 */
export function resolveInstance(doc: CanvasDocument, instanceId: NodeId): ResolvedInstance {
  const instance = lookup(doc.nodes, instanceId);
  if (instance === undefined) {
    throw new OpError('NODE_NOT_FOUND', `node ${instanceId} does not exist`);
  }
  const componentId = instance.kind === 'instance' ? localComponentOf(instance) : undefined;
  const component = componentId === undefined ? undefined : lookup(doc.components, componentId);
  if (component === undefined) {
    throw new OpError('INVALID_OP', `node ${instanceId} is not an instance of a local component`);
  }
  const nodes: Record<NodeId, CanvasNode> = {};
  const variants = component.variants ?? [];
  const choose = (axis: VariantDef): string => chosenOption(axis, instance.props);
  for (const node of walk(doc.nodes, component.root)) {
    const style = variants.length === 0 ? node.style : variantStyleOf(node, variants, choose);
    nodes[node.id] = style === node.style ? node : { ...node, style };
  }
  for (const { name, target } of component.props) {
    const node = lookup(nodes, target.node);
    if (node === undefined || !Object.hasOwn(instance.props, name)) continue;
    nodes[target.node] = withField(node, target.field, instance.props[name]);
  }
  return { nodes, root: component.root };
}
