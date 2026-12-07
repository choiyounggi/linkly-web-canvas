// Component variants: the limits, the checks the ops and validateDocument
// share, and how an instance's chosen options become a node's style.
import { lookup } from './document';
import { isValidPropName } from './names';
import type { ComponentPropDef, CanvasNode, Style, VariantDef, VariantStyles } from './types';

export const MAX_VARIANT_AXES = 3;
export const MIN_VARIANT_OPTIONS = 2;
export const MAX_VARIANT_OPTIONS = 8;
/** The most option combinations the axes one node has styles on may give. */
export const MAX_VARIANT_COMBINATIONS = 64;
const OPTION_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

export interface VariantDefProblem {
  /** DUPLICATE_NAME: an axis shares its name (case ignored) with another axis or an exposed prop. */
  code: 'DUPLICATE_NAME' | 'INVALID';
  /** Index of the axis in `variants`. */
  index: number;
  message: string;
}

/**
 * What is wrong with a component's axes given its exposed `props`, in axis
 * order: more than MAX_VARIANT_AXES axes, a name that is not a prop name or
 * that another axis or prop has (case ignored), an option count outside
 * 2..8, an option that is not a letter then up to 31 letters or digits or
 * that repeats (case ignored), a default that is not an option.
 */
export function variantDefProblems(
  variants: readonly VariantDef[],
  props: readonly ComponentPropDef[],
): VariantDefProblem[] {
  const out: VariantDefProblem[] = [];
  if (variants.length > MAX_VARIANT_AXES) {
    out.push({
      code: 'INVALID',
      index: MAX_VARIANT_AXES,
      message: `${variants.length} variant axes; at most ${MAX_VARIANT_AXES}`,
    });
  }
  const propNames = new Set(props.map((prop) => prop.name.toLowerCase()));
  const axisNames = new Set<string>();
  variants.forEach(({ name, options, default: fallback }, index) => {
    const add = (code: VariantDefProblem['code'], message: string): void => {
      out.push({ code, index, message });
    };
    const folded = name.toLowerCase();
    if (!isValidPropName(name)) add('INVALID', `axis name ${JSON.stringify(name)} is not valid`);
    else if (axisNames.has(folded)) add('DUPLICATE_NAME', `axis ${name} appears twice`);
    else if (propNames.has(folded))
      add('DUPLICATE_NAME', `axis ${name} has an exposed prop's name`);
    axisNames.add(folded);
    if (options.length < MIN_VARIANT_OPTIONS || options.length > MAX_VARIANT_OPTIONS) {
      add(
        'INVALID',
        `axis ${name} has ${options.length} options; ${MIN_VARIANT_OPTIONS} to ${MAX_VARIANT_OPTIONS}`,
      );
    }
    const seen = new Set<string>();
    for (const option of options) {
      if (!OPTION_NAME.test(option)) {
        add('INVALID', `axis ${name}: option ${JSON.stringify(option)} is not a valid option name`);
      } else if (seen.has(option.toLowerCase())) {
        add('INVALID', `axis ${name}: option ${option} appears twice`);
      }
      seen.add(option.toLowerCase());
    }
    if (!options.includes(fallback)) {
      add('INVALID', `axis ${name}: default ${JSON.stringify(fallback)} is not one of its options`);
    }
  });
  return out;
}

export interface VariantStylesProblem {
  code: 'UNKNOWN_VARIANT' | 'TOO_MANY_VARIANT_COMBINATIONS';
  /** Inside `variantStyles`: [] for the whole, [axis] or [axis, option]. */
  path: string[];
  message: string;
}

/**
 * What is wrong with a node's variantStyles against the axes of the
 * component whose tree holds it (`variants` undefined: the node is in no
 * component): an axis or option the component does not have, or axes whose
 * option counts multiply past MAX_VARIANT_COMBINATIONS.
 */
export function variantStylesProblems(
  variants: readonly VariantDef[] | undefined,
  styles: VariantStyles,
): VariantStylesProblem[] {
  if (variants === undefined) {
    return [{ code: 'UNKNOWN_VARIANT', path: [], message: 'variant styles outside a component' }];
  }
  const out: VariantStylesProblem[] = [];
  let combinations = 1;
  for (const [axisName, options] of Object.entries(styles)) {
    const axis = variants.find((candidate) => candidate.name === axisName);
    if (axis === undefined) {
      out.push({
        code: 'UNKNOWN_VARIANT',
        path: [axisName],
        message: `the component has no axis ${axisName}`,
      });
      continue;
    }
    combinations *= axis.options.length;
    for (const option of Object.keys(options)) {
      if (!axis.options.includes(option)) {
        out.push({
          code: 'UNKNOWN_VARIANT',
          path: [axisName, option],
          message: `axis ${axisName} has no option ${option}`,
        });
      }
    }
  }
  if (combinations > MAX_VARIANT_COMBINATIONS) {
    out.push({
      code: 'TOO_MANY_VARIANT_COMBINATIONS',
      path: [],
      message: `${combinations} option combinations; at most ${MAX_VARIANT_COMBINATIONS}`,
    });
  }
  return out;
}

const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/**
 * `styles` with only the axes in `variants` (all of them when undefined) and
 * their options, and without empty option layers or axes.
 */
export function prunedVariantStyles(
  styles: VariantStyles,
  variants?: readonly VariantDef[],
): VariantStyles {
  const out: VariantStyles = {};
  for (const [axisName, options] of Object.entries(styles)) {
    const axis = variants?.find((candidate) => candidate.name === axisName);
    if (variants !== undefined && axis === undefined) continue;
    const kept: Record<string, Style> = {};
    for (const [option, style] of Object.entries(options)) {
      if (!isEmpty(style) && (axis === undefined || axis.options.includes(option))) {
        kept[option] = style;
      }
    }
    if (!isEmpty(kept)) out[axisName] = kept;
  }
  return out;
}

/** Whether `value` is one of `axis`'s options. */
export const isVariantValue = (axis: VariantDef, value: unknown): value is string =>
  typeof value === 'string' && axis.options.includes(value);

/** The option an instance with `props` uses on `axis`: its value when valid, else the default. */
export const chosenOption = (axis: VariantDef, props: Record<string, unknown>): string => {
  const value = Object.hasOwn(props, axis.name) ? props[axis.name] : undefined;
  return isVariantValue(axis, value) ? value : axis.default;
};

/**
 * `node.style` with the variant layer of each axis's chosen option merged
 * over it, in axis order. `node.style` itself when no layer applies.
 */
export function variantStyleOf(
  node: CanvasNode,
  variants: readonly VariantDef[],
  choose: (axis: VariantDef) => string,
): Style {
  const styles = node.variantStyles;
  if (styles === undefined) return node.style;
  let style = node.style;
  for (const axis of variants) {
    const options = lookup(styles, axis.name);
    const layer = options === undefined ? undefined : lookup(options, choose(axis));
    if (layer !== undefined && !isEmpty(layer)) style = { ...style, ...layer };
  }
  return style;
}

/** The axes of `variants`, in order, that `node` has variant styles on. */
export const styledAxes = (node: CanvasNode, variants: readonly VariantDef[]): VariantDef[] =>
  variants.filter((axis) => {
    const options =
      node.variantStyles === undefined ? undefined : lookup(node.variantStyles, axis.name);
    return options !== undefined && !isEmpty(options);
  });
