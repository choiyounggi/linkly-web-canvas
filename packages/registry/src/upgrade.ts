// Comparing two versions of one pack (T4.8): what the new manifests take away,
// and which document nodes use something that goes away. Pure data in and out:
// the editor shows the result and turns it into the upgrade's cleanup ops.
import type { CanvasDocument, CanvasNode, NodeId } from '@linkly/ir';
import type { ComponentManifest, ComponentPack, PropSpecType } from './types';

/**
 * What `after` takes away from `before`, by component name. Every list is
 * sorted by component, then prop or slot name; all empty means no change that
 * can break a node (added components, props and options are not listed).
 */
export interface PackManifestDiff {
  removedComponents: string[];
  /** Props `after` no longer has, with their old type. A slot prop is listed in `removedSlots` instead. */
  removedProps: { component: string; prop: string; type: PropSpecType }[];
  /** Props both have with another PropSpec `type`. */
  changedPropTypes: { component: string; prop: string; from: PropSpecType; to: PropSpecType }[];
  /** Enum props (enum in both) whose options lost some; `options` in `before`'s order. */
  removedEnumOptions: { component: string; prop: string; options: string[] }[];
  /**
   * Slots `after` no longer has: keys of `slots`, slot props, and `children`
   * for a component that could have children and no longer can.
   */
  removedSlots: { component: string; slot: string }[];
}

/** The page or local component original a node belongs to. */
export interface UpgradeOwner {
  kind: 'page' | 'component';
  id: string;
  name: string;
}

/**
 * `exposed` (on a local instance): the exposed prop whose override reaches
 * pack prop `prop`; the instance's value is under that name. `event`: the
 * value is the node's handler in `events`, not a prop value.
 */
export type UpgradeProblem =
  | { kind: 'component-removed' }
  | { kind: 'prop-removed'; prop: string; exposed?: string; event?: true }
  | {
      kind: 'prop-type-changed';
      prop: string;
      from: PropSpecType;
      to: PropSpecType;
      exposed?: string;
    }
  /** `value`: the node's value, one of the removed options. */
  | { kind: 'enum-option-removed'; prop: string; value: string; exposed?: string }
  | { kind: 'slot-removed'; slot: string }
  /** On a pack node: exposed prop `exposed` of local component `componentId` targets removed `prop`. */
  | { kind: 'exposed-prop-removed'; prop: string; componentId: string; exposed: string };

export interface UpgradeImpactNode {
  nodeId: NodeId;
  /** The pack component's name; on a local instance, its local component's name. */
  component: string;
  owner: UpgradeOwner;
  problems: UpgradeProblem[];
}

/** The name a node's children are passed as: the only slot a document can fill. */
export const CHILDREN_SLOT = 'children';

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const manifestsOf = (pack: ComponentPack<unknown>): Map<string, ComponentManifest> =>
  new Map(pack.components.map(({ manifest }) => [manifest.name, manifest]));

/** Every slot a manifest has (see `removedSlots`). */
function slotNames(manifest: ComponentManifest): Set<string> {
  const names = new Set(Object.keys(manifest.slots ?? {}));
  for (const [name, spec] of Object.entries(manifest.props)) {
    // `children` is a slot exactly when the component can have children.
    if (spec.type === 'slot' && name !== CHILDREN_SLOT) names.add(name);
  }
  if (manifest.canHaveChildren) names.add(CHILDREN_SLOT);
  return names;
}

/** True when `diff` lists nothing. */
export const isEmptyPackDiff = (diff: PackManifestDiff): boolean =>
  diff.removedComponents.length === 0 &&
  diff.removedProps.length === 0 &&
  diff.changedPropTypes.length === 0 &&
  diff.removedEnumOptions.length === 0 &&
  diff.removedSlots.length === 0;

/** What `after` takes away from `before` (see PackManifestDiff). */
export function diffPackManifests(
  before: ComponentPack<unknown>,
  after: ComponentPack<unknown>,
): PackManifestDiff {
  const diff: PackManifestDiff = {
    removedComponents: [],
    removedProps: [],
    changedPropTypes: [],
    removedEnumOptions: [],
    removedSlots: [],
  };
  const next = manifestsOf(after);
  const old = manifestsOf(before);
  for (const name of [...old.keys()].sort(byName)) {
    const was = old.get(name) as ComponentManifest;
    const now = next.get(name);
    if (now === undefined) {
      diff.removedComponents.push(name);
      continue;
    }
    for (const prop of Object.keys(was.props).sort(byName)) {
      const from = was.props[prop];
      const to = Object.hasOwn(now.props, prop) ? now.props[prop] : undefined;
      if (from === undefined) continue;
      if (to === undefined) {
        if (from.type !== 'slot')
          diff.removedProps.push({ component: name, prop, type: from.type });
      } else if (from.type !== to.type) {
        diff.changedPropTypes.push({ component: name, prop, from: from.type, to: to.type });
      } else if (from.type === 'enum' && to.type === 'enum') {
        const kept = new Set(to.options);
        const options = from.options.filter((option) => !kept.has(option));
        if (options.length > 0) diff.removedEnumOptions.push({ component: name, prop, options });
      }
    }
    const slotsNow = slotNames(now);
    for (const slot of [...slotNames(was)].sort(byName)) {
      if (!slotsNow.has(slot)) diff.removedSlots.push({ component: name, slot });
    }
  }
  return diff;
}

/** Pages, then local component originals, each tree in pre-order; a node reached twice once. */
function* ownedNodes(doc: CanvasDocument): Generator<{ node: CanvasNode; owner: UpgradeOwner }> {
  const trees: { root: NodeId; owner: UpgradeOwner }[] = [
    ...Object.values(doc.pages).map((page) => ({
      root: page.root,
      owner: { kind: 'page' as const, id: page.id, name: page.name },
    })),
    ...Object.values(doc.components).map((component) => ({
      root: component.root,
      owner: { kind: 'component' as const, id: component.id, name: component.name },
    })),
  ];
  const seen = new Set<NodeId>();
  for (const { root, owner } of trees) {
    const stack = [root];
    while (stack.length > 0) {
      const id = stack.pop() as NodeId;
      const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
      if (node === undefined || seen.has(id)) continue;
      seen.add(id);
      yield { node, owner };
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
    }
  }
}

/** What `diff` breaks on one instance of `component`; [] when nothing it has goes away. */
function problemsOf(node: CanvasNode, component: string, diff: PackManifestDiff): UpgradeProblem[] {
  if (diff.removedComponents.includes(component)) return [{ kind: 'component-removed' }];
  const has = (prop: string) => Object.hasOwn(node.props, prop);
  const problems: UpgradeProblem[] = [];
  for (const entry of diff.removedProps) {
    if (entry.component !== component) continue;
    if (has(entry.prop)) problems.push({ kind: 'prop-removed', prop: entry.prop });
    // An event prop's value is the handler in `events`.
    if (
      entry.type === 'event' &&
      node.events !== undefined &&
      Object.hasOwn(node.events, entry.prop)
    ) {
      problems.push({ kind: 'prop-removed', prop: entry.prop, event: true });
    }
  }
  for (const entry of diff.changedPropTypes) {
    if (entry.component === component && has(entry.prop)) {
      problems.push({
        kind: 'prop-type-changed',
        prop: entry.prop,
        from: entry.from,
        to: entry.to,
      });
    }
  }
  for (const entry of diff.removedEnumOptions) {
    if (entry.component !== component || !has(entry.prop)) continue;
    // A token or a binding is not one of the options.
    const value = node.props[entry.prop];
    if (typeof value === 'string' && entry.options.includes(value)) {
      problems.push({ kind: 'enum-option-removed', prop: entry.prop, value });
    }
  }
  for (const entry of diff.removedSlots) {
    // Children are the only slot contents a document holds; other slots are always empty.
    if (entry.component === component && entry.slot === CHILDREN_SLOT && node.children.length > 0) {
      problems.push({ kind: 'slot-removed', slot: entry.slot });
    }
  }
  return problems;
}

/** An exposed prop of a local component that targets a prop of one of the pack's nodes. */
interface Exposure {
  exposed: string;
  node: NodeId;
  /** The pack component of `node`. */
  component: string;
  prop: string;
}

/** Per local component id, its exposed props that target `props.*` of a node of pack `packId`. */
function exposuresOf(doc: CanvasDocument, packId: string): Map<string, Exposure[]> {
  const out = new Map<string, Exposure[]>();
  for (const component of Object.values(doc.components)) {
    const list: Exposure[] = [];
    for (const { name, target } of component.props) {
      const node = Object.hasOwn(doc.nodes, target.node) ? doc.nodes[target.node] : undefined;
      const ref = node?.component;
      if (ref?.source !== 'pack' || ref.pack !== packId || !target.field.startsWith('props.')) {
        continue;
      }
      list.push({
        exposed: name,
        node: target.node,
        component: ref.name,
        prop: target.field.slice(6),
      });
    }
    if (list.length > 0) out.set(component.id, list);
  }
  return out;
}

/** What `diff` breaks in a local instance's overrides of `exposures`; [] when nothing. */
function overrideProblems(
  node: CanvasNode,
  exposures: readonly Exposure[],
  diff: PackManifestDiff,
): UpgradeProblem[] {
  const problems: UpgradeProblem[] = [];
  const overridden = exposures.filter((e) => Object.hasOwn(node.props, e.exposed));
  const matching = (entry: { component: string; prop: string }) =>
    overridden.filter((e) => e.component === entry.component && e.prop === entry.prop);
  for (const entry of diff.removedProps) {
    for (const { exposed } of matching(entry)) {
      problems.push({ kind: 'prop-removed', prop: entry.prop, exposed });
    }
  }
  for (const entry of diff.changedPropTypes) {
    for (const { exposed } of matching(entry)) {
      problems.push({
        kind: 'prop-type-changed',
        prop: entry.prop,
        from: entry.from,
        to: entry.to,
        exposed,
      });
    }
  }
  for (const entry of diff.removedEnumOptions) {
    for (const { exposed } of matching(entry)) {
      const value = node.props[exposed];
      if (typeof value === 'string' && entry.options.includes(value)) {
        problems.push({ kind: 'enum-option-removed', prop: entry.prop, value, exposed });
      }
    }
  }
  return problems;
}

/**
 * The nodes that `diff` breaks, in every page and local component original
 * (pages first, each tree in pre-order), each with what breaks:
 * - nodes of pack `packId` with a value (or, for an event prop, a handler)
 *   the new version cannot take; a prop the node has no value for breaks
 *   nothing;
 * - a pack node a local component exposes a removed prop of, since that
 *   exposed prop must go (`exposed-prop-removed`);
 * - local instances whose override of an exposed prop reaches a removed or
 *   retyped prop, or is a removed option.
 */
export function upgradeImpact(
  doc: CanvasDocument,
  packId: string,
  diff: PackManifestDiff,
): UpgradeImpactNode[] {
  const exposures = exposuresOf(doc, packId);
  const deadExposures = new Map<NodeId, UpgradeProblem[]>();
  for (const [componentId, list] of exposures) {
    for (const { exposed, node, component, prop } of list) {
      if (!diff.removedProps.some((e) => e.component === component && e.prop === prop)) continue;
      const problem: UpgradeProblem = { kind: 'exposed-prop-removed', prop, componentId, exposed };
      deadExposures.set(node, [...(deadExposures.get(node) ?? []), problem]);
    }
  }
  const out: UpgradeImpactNode[] = [];
  for (const { node, owner } of ownedNodes(doc)) {
    const ref = node.component;
    if (ref?.source === 'pack' && ref.pack === packId) {
      const problems = problemsOf(node, ref.name, diff);
      // A removed component stays the only problem: the upgrade is blocked anyway.
      if (problems[0]?.kind !== 'component-removed')
        problems.push(...(deadExposures.get(node.id) ?? []));
      if (problems.length > 0) out.push({ nodeId: node.id, component: ref.name, owner, problems });
    } else if (ref?.source === 'local') {
      const list = exposures.get(ref.id);
      const problems = list === undefined ? [] : overrideProblems(node, list, diff);
      const name = Object.hasOwn(doc.components, ref.id) ? doc.components[ref.id]?.name : undefined;
      if (problems.length > 0) {
        out.push({ nodeId: node.id, component: name ?? ref.id, owner, problems });
      }
    }
  }
  return out;
}
