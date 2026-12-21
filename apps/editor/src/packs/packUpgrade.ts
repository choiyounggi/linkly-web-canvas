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
      return `속성 ${problem.prop}이(가) 없어져 값을 지웁니다`;
    case 'prop-type-changed':
      return `속성 ${problem.prop}의 종류가 ${problem.from}에서 ${problem.to}(으)로 바뀌어 값을 지웁니다`;
    case 'enum-option-removed': {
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
 * setPack to the new build, then one setProps per node that has values the
 * new version cannot take: a removed or retyped prop is deleted, a removed
 * enum option becomes the new default (deleted when there is none). Removed
 * components and slots are left for the user.
 */
export function upgradeOps(plan: UpgradePlan, impact: readonly UpgradeImpactNode[]): Op[] {
  const ops: Op[] = [{ t: 'setPack', id: plan.id, ref: plan.ref }];
  for (const { nodeId, component, problems } of impact) {
    const patch: Record<string, Value<unknown> | null> = {};
    for (const problem of problems) {
      if (problem.kind === 'prop-removed' || problem.kind === 'prop-type-changed') {
        patch[problem.prop] = null;
      } else if (problem.kind === 'enum-option-removed') {
        patch[problem.prop] = enumDefault(plan.after, component, problem.prop) ?? null;
      }
    }
    if (Object.keys(patch).length > 0) ops.push({ t: 'setProps', id: nodeId, patch });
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
  const impact = upgradeImpact(editor.getState().doc, plan.id, plan.diff);
  const blocked = removedComponentNodes(impact);
  if (blocked > 0) return { ok: false, blocked };
  const result = editor.getState().dispatch(upgradeOps(plan, impact), { label });
  if (result.ok) return { ok: true };
  return {
    ok: false,
    reason: typeof result.error === 'string' ? result.error : result.error.message,
  };
}
