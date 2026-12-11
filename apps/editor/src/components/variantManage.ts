// A component's variant axes as the component panel changes them, as pure
// functions of the document: the single op each change sends (so one ⌘Z
// undoes it, data included), what removing an axis or option would erase,
// and the Korean sentence for a refused change. The name and count rules are
// the IR's: a refused op is reported, never checked again here.
import {
  collectSubtree,
  findInstances,
  isVariantValue,
  OpError,
  planRenameVariant,
  type CanvasDocument,
  type ComponentDef,
  type Op,
  type SetComponentOp,
  type VariantDef,
  type VariantRename,
} from '@linkly/ir';
import { instancesWith, type Override } from './componentManage';
import { errorText, type ErrorText } from './componentModel';

// @linkly/ir's MAX_VARIANT_AXES, MIN_VARIANT_OPTIONS and MAX_VARIANT_OPTIONS:
// its entry does not export them. Only buttons are disabled with these; the
// ops are still checked by the IR (variantManage.test.ts pins them to it).
export const MAX_AXES = 3;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;

const withVariants = (component: ComponentDef, variants: VariantDef[]): SetComponentOp => ({
  t: 'setComponent',
  id: component.id,
  patch: { variants },
});

const mapAxis = (
  component: ComponentDef,
  axis: string,
  change: (def: VariantDef) => VariantDef,
): SetComponentOp =>
  withVariants(
    component,
    (component.variants ?? []).map((def) => (def.name === axis ? change(def) : def)),
  );

/** Adds axis `name` with `options` after the others; its default is the first option. */
export const addAxisOp = (
  component: ComponentDef,
  name: string,
  options: readonly string[],
): SetComponentOp =>
  withVariants(component, [
    ...(component.variants ?? []),
    { name, options: [...options], default: options[0] ?? '' },
  ]);

/** Removes axis `axis`; the IR also drops its node styles and instance values (the inverse restores them). */
export const removeAxisOp = (component: ComponentDef, axis: string): SetComponentOp =>
  withVariants(
    component,
    (component.variants ?? []).filter((def) => def.name !== axis),
  );

/** Adds `option` at the end of axis `axis`. */
export const addOptionOp = (
  component: ComponentDef,
  axis: string,
  option: string,
): SetComponentOp =>
  mapAxis(component, axis, (def) => ({ ...def, options: [...def.options, option] }));

/** The default of `def` once `option` is removed: the first option left when it was the default. */
const defaultWithout = (def: VariantDef, option: string): string =>
  def.default === option ? (def.options.find((each) => each !== option) ?? '') : def.default;

/**
 * Removes `option` from axis `axis`; when it was the default, the first
 * option left becomes the default. The IR drops its node styles and the
 * instance values choosing it.
 */
export const removeOptionOp = (
  component: ComponentDef,
  axis: string,
  option: string,
): SetComponentOp =>
  mapAxis(component, axis, (def) => ({
    ...def,
    options: def.options.filter((each) => each !== option),
    default: defaultWithout(def, option),
  }));

/** Makes `option` the default of axis `axis`. */
export const setDefaultOp = (
  component: ComponentDef,
  axis: string,
  option: string,
): SetComponentOp => mapAxis(component, axis, (def) => ({ ...def, default: option }));

/** The one op planRenameVariant makes (it moves styles and instance values with the name). Throws its OpError. */
export function renameVariantOp(
  doc: CanvasDocument,
  componentId: string,
  rename: VariantRename,
): Op {
  const [op] = planRenameVariant(doc, componentId, rename);
  if (op === undefined) throw new OpError('INVALID_OP', 'planRenameVariant made no op');
  return op;
}

/** What removing an axis or one option erases. */
export interface VariantRemoval {
  /** Variant style layers (one node, one option) in the component's tree. */
  styles: number;
  /** The instances whose chosen value goes, in document order, each with that value. */
  instances: Override[];
  /**
   * Removing the default option: the option that becomes the default, and
   * how many instances choose no option of their own (they change with it).
   */
  defaultChange?: { to: string; instances: number };
}

/** What removing axis `axis` (or only its `option`) of `component` would erase from `doc`. */
export function variantRemoval(
  doc: CanvasDocument,
  component: ComponentDef,
  axis: string,
  option?: string,
): VariantRemoval {
  const def = (component.variants ?? []).find((each) => each.name === axis);
  if (def === undefined) return { styles: 0, instances: [] };
  let styles = 0;
  for (const node of collectSubtree(doc, component.root)) {
    const layers = node.variantStyles?.[axis] ?? {};
    styles += Object.keys(layers).filter((each) => option === undefined || each === option).length;
  }
  const chosen = (props: Record<string, unknown>): unknown =>
    Object.hasOwn(props, axis) ? props[axis] : undefined;
  const instances = instancesWith(doc, component.id, axis, (props) =>
    option === undefined ? isVariantValue(def, chosen(props)) : chosen(props) === option,
  );
  if (option === undefined || def.default !== option) return { styles, instances };
  const unchosen = findInstances(doc, component.id).filter(
    (id) => !isVariantValue(def, chosen(doc.nodes[id]?.props ?? {})),
  ).length;
  return {
    styles,
    instances,
    defaultChange: { to: defaultWithout(def, option), instances: unchosen },
  };
}

/** Names the IR refused: what the rules are, in Korean. */
const NAME_RULE =
  '이름은 영문자로 시작하고 영문자·숫자만 쓸 수 있습니다(옵션은 32자까지). 예약된 이름(key, style 등)과 한 축 안에서 겹치는 옵션은 쓸 수 없습니다';
const DUPLICATE_AXIS = '다른 축이나 밖에서 바꿀 수 있는 값과 이름이 겹칩니다';

/** The sentence for a refused change of the variant section; `fallback` for anything not ours. */
export function variantErrorText(error: unknown, fallback: string): ErrorText {
  if (error instanceof OpError) {
    if (error.code === 'DUPLICATE_NAME') return { message: DUPLICATE_AXIS };
    if (error.code === 'INVALID_OP') return { message: NAME_RULE };
  }
  return errorText(error, fallback);
}
