// A pack upgrade (T4.8): the new version's manifests compared with the pinned
// one's, the nodes that change, and the one dispatch that pins the new build
// and clears what the new version cannot take. One ⌘Z undoes all of it.
import type { CanvasDocument, NodeId, Op, PackRef, Value } from '@linkly/ir';
import {
  diffPackManifests,
  upgradeImpact,
  type ComponentPack,
  type PackManifestDiff,
  type UpgradeImpactNode,
  type UpgradeProblem,
} from '@linkly/registry';
import { nodeLabel } from '../model/nodeModel';
import { PAGE_SURFACE, type EditorStore, type Surface } from '../store';
import { noTransaction } from './buildRequests';

/** Everything the 팩 업그레이드 dialog shows and the upgrade sends. */
export interface UpgradePlan {
  id: string;
  /** What the dialog's first line calls the pack: the adapter's label, or the id. */
  label: string;
  from: string;
  to: string;
  ref: PackRef;
  after: ComponentPack<unknown>;
  diff: PackManifestDiff;
}

export const upgradeLabel = (id: string, from: string, to: string): string =>
  `팩 업그레이드: ${id} ${from} → ${to}`;
export const removedBlockText = (count: number): string =>
  `새 버전에 없는 컴포넌트를 쓰는 노드가 ${count}개 있습니다. 먼저 지우거나 바꾸세요`;
export const slotWarningText = (slot: string): string => `슬롯 ${slot}의 자식이 화면에서 빠집니다`;
export const NO_IMPACT_TEXT = '영향받는 노드가 없습니다';

export function planUpgrade(options: {
  id: string;
  label: string;
  ref: PackRef;
  before: ComponentPack<unknown>;
  after: ComponentPack<unknown>;
}): UpgradePlan {
  const { id, label, ref, before, after } = options;
  return {
    id,
    label,
    from: before.version,
    to: ref.version,
    ref,
    after,
    diff: diffPackManifests(before, after),
  };
}

/** The new default of an enum prop, when the new version has one; else undefined. */
function enumDefault(after: ComponentPack<unknown>, component: string, prop: string) {
  const spec = after.components.find((entry) => entry.manifest.name === component)?.manifest.props[
    prop
  ];
  return spec?.type === 'enum' && spec.default !== undefined && spec.options.includes(spec.default)
    ? spec.default
    : undefined;
}

/** One sentence per problem: what breaks and what the upgrade does about it. */
export function problemText(
  problem: UpgradeProblem,
  component: string,
  after: ComponentPack<unknown>,
): string {
  switch (problem.kind) {
    case 'component-removed':
      return `새 버전에 ${component}이(가) 없습니다`;
    case 'prop-removed':
      if (problem.event === true) return `이벤트 ${problem.prop}이(가) 없어져 핸들러를 지웁니다`;
      if (problem.exposed !== undefined) {
        return `노출 prop ${problem.exposed}이(가) 가리키는 속성 ${problem.prop}이(가) 없어져 덮어쓴 값을 지웁니다`;
      }
      return `속성 ${problem.prop}이(가) 없어져 값을 지웁니다`;
    case 'prop-type-changed':
      if (problem.exposed !== undefined) {
        return `노출 prop ${problem.exposed}이(가) 가리키는 속성 ${problem.prop}의 종류가 ${problem.from}에서 ${problem.to}(으)로 바뀌어 덮어쓴 값을 지웁니다`;
      }
      return `속성 ${problem.prop}의 종류가 ${problem.from}에서 ${problem.to}(으)로 바뀌어 값을 지웁니다`;
    case 'exposed-prop-removed':
      return `속성 ${problem.prop}이(가) 없어져 노출 prop ${problem.exposed}을(를) 컴포넌트에서 뺍니다`;
    case 'enum-option-removed': {
      if (problem.exposed !== undefined) {
        return `노출 prop ${problem.exposed}의 선택지 ${problem.value}이(가) 없어져 덮어쓴 값을 지웁니다`;
      }
      const fallback = enumDefault(after, component, problem.prop);
      return fallback === undefined
        ? `속성 ${problem.prop}의 선택지 ${problem.value}이(가) 없어져 값을 지웁니다`
        : `속성 ${problem.prop}의 선택지 ${problem.value}이(가) 없어져 ${fallback}(으)로 바꿉니다`;
    }
    case 'slot-removed':
      return slotWarningText(problem.slot);
  }
}

/** One row of the dialog's list. */
export interface ImpactRow {
  nodeId: NodeId;
  /** The layer name, else the component's name. */
  name: string;
  /** The page's name, or "컴포넌트 <이름>". */
  place: string;
  /** Where the node is shown: its page, or its component's original. */
  surface: Surface;
  problems: string[];
}

export function impactRows(
  doc: CanvasDocument,
  impact: readonly UpgradeImpactNode[],
  after: ComponentPack<unknown>,
): ImpactRow[] {
  return impact.map(({ nodeId, component, owner, problems }) => {
    const node = Object.hasOwn(doc.nodes, nodeId) ? doc.nodes[nodeId] : undefined;
    return {
      nodeId,
      name: node === undefined ? component : nodeLabel(node, doc.components),
      place: owner.kind === 'page' ? owner.name : `컴포넌트 ${owner.name}`,
      surface: owner.kind === 'page' ? PAGE_SURFACE : { kind: 'component', id: owner.id },
      problems: problems.map((problem) => problemText(problem, component, after)),
    };
  });
}

/** How many nodes use a component the new version does not have: any blocks the upgrade. */
export const removedComponentNodes = (impact: readonly UpgradeImpactNode[]): number =>
  impact.filter((entry) => entry.problems.some((p) => p.kind === 'component-removed')).length;

/**
 * setPack to the new build, then per node, in `impact` order, one setProps for
 * the values the new version cannot take (a removed or retyped prop is
 * deleted, a removed enum option becomes the new default, deleted when there
 * is none; an instance's override of an exposed prop is deleted) and one
 * setEvent per removed event handler. Last, one setComponent per local
 * component that exposes a removed prop, dropping those exposed props (after
 * the setProps, which already deleted their overrides). Removed components
 * and slots are left for the user.
 */
export function upgradeOps(
  plan: UpgradePlan,
  impact: readonly UpgradeImpactNode[],
  doc: CanvasDocument,
): Op[] {
  const ops: Op[] = [{ t: 'setPack', id: plan.id, ref: plan.ref }];
  const dropped = new Map<string, Set<string>>();
  for (const { nodeId, component, problems } of impact) {
    const patch: Record<string, Value<unknown> | null> = {};
    const events: Op[] = [];
    for (const problem of problems) {
      if (problem.kind === 'exposed-prop-removed') {
        const names = dropped.get(problem.componentId) ?? new Set<string>();
        dropped.set(problem.componentId, names.add(problem.exposed));
      } else if (problem.kind === 'prop-removed' && problem.event === true) {
        events.push({ t: 'setEvent', id: nodeId, event: problem.prop, handler: null });
      } else if (
        problem.kind === 'prop-removed' ||
        problem.kind === 'prop-type-changed' ||
        problem.kind === 'enum-option-removed'
      ) {
        if (problem.exposed !== undefined) patch[problem.exposed] = null;
        else if (problem.kind !== 'enum-option-removed') patch[problem.prop] = null;
        else patch[problem.prop] = enumDefault(plan.after, component, problem.prop) ?? null;
      }
    }
    if (Object.keys(patch).length > 0) ops.push({ t: 'setProps', id: nodeId, patch });
    ops.push(...events);
  }
  for (const [componentId, names] of dropped) {
    const def = Object.hasOwn(doc.components, componentId)
      ? doc.components[componentId]
      : undefined;
    if (def === undefined) continue;
    const props = def.props.filter((prop) => !names.has(prop.name));
    ops.push({ t: 'setComponent', id: componentId, patch: { props } });
  }
  return ops;
}

export type UpgradeResult =
  { ok: true } | { ok: false; blocked: number } | { ok: false; reason: string };

/**
 * Sends the upgrade as one dispatch labelled `label`, against the document as
 * it is now (waiting for an open drag first). Refused, sending nothing, while
 * a node uses a removed component.
 */
export async function dispatchUpgrade(
  editor: EditorStore,
  plan: UpgradePlan,
  label: string,
): Promise<UpgradeResult> {
  await noTransaction(editor);
  const { doc } = editor.getState();
  const impact = upgradeImpact(doc, plan.id, plan.diff);
  const blocked = removedComponentNodes(impact);
  if (blocked > 0) return { ok: false, blocked };
  const result = editor.getState().dispatch(upgradeOps(plan, impact, doc), { label });
  if (result.ok) return { ok: true };
  return {
    ok: false,
    reason: typeof result.error === 'string' ? result.error : result.error.message,
  };
}
