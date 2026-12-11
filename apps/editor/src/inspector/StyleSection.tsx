import {
  isVariantValue,
  variantStyleOf,
  type Breakpoint,
  type CanvasDocument,
  type CanvasNode,
  type InteractionState,
  type Op,
  type Patch,
  type Style,
  type VariantDef,
} from '@linkly/ir';
import { effectiveStyle, stateStyle, stateStyleOp, styleOpAt } from '../model/nodeModel';
import { BREAKPOINTS } from '../shell/breakpoints';
import type { VariantTarget } from '../store';
import { SelectField, ValueField, type Option, type TokenKind } from './fields';
import { breakpointNote } from './LayoutSection';
import { parseColor, parseCssText, parseNumber, parseSize, sameValue, type Parsed } from './parse';
import styles from './Inspector.module.css';

type StyleKey = keyof Style;

interface TextSpec {
  key: StyleKey;
  label: string;
  parse: (text: string) => Parsed<unknown>;
  tokenKind?: TokenKind;
}

interface SelectSpec {
  key: StyleKey;
  label: string;
  options: readonly Option[];
}

const number = (text: string) => parseNumber(text);
const length = (text: string) => parseNumber(text, { min: 0 });

/** The warning under X / Y when the node is drawn outside its free parent. */
export function outsideParentText(breakpoint: Breakpoint): string {
  const name = BREAKPOINTS.find((bp) => bp.id === breakpoint)?.name ?? breakpoint;
  return `부모 프레임 밖으로 나갔습니다. ${name}에서 잘리거나 겹쳐 보일 수 있습니다`;
}

const POSITION: TextSpec[] = [
  { key: 'x', label: 'X', parse: number },
  { key: 'y', label: 'Y', parse: number },
];

const TEXT_FIELDS: TextSpec[] = [
  { key: 'width', label: '너비', parse: parseSize },
  { key: 'height', label: '높이', parse: parseSize },
  { key: 'paddingTop', label: '안쪽 여백 위', parse: length, tokenKind: 'length' },
  { key: 'paddingRight', label: '안쪽 여백 오른쪽', parse: length, tokenKind: 'length' },
  { key: 'paddingBottom', label: '안쪽 여백 아래', parse: length, tokenKind: 'length' },
  { key: 'paddingLeft', label: '안쪽 여백 왼쪽', parse: length, tokenKind: 'length' },
  { key: 'background', label: '배경색', parse: parseColor, tokenKind: 'color' },
  { key: 'color', label: '글자색', parse: parseColor, tokenKind: 'color' },
  { key: 'borderColor', label: '테두리 색', parse: parseColor, tokenKind: 'color' },
  { key: 'borderWidth', label: '테두리 두께', parse: length, tokenKind: 'length' },
  { key: 'borderRadius', label: '모서리 둥글기', parse: length, tokenKind: 'length' },
];

const BORDER_STYLE: SelectSpec = {
  key: 'borderStyle',
  label: '테두리 모양',
  options: [
    { value: '', label: '기본' },
    { value: 'none', label: '없음' },
    { value: 'solid', label: '실선' },
    { value: 'dashed', label: '점선' },
  ],
};

const OPACITY: TextSpec = {
  key: 'opacity',
  label: '불투명도',
  parse: (text) => parseNumber(text, { min: 0, max: 1 }),
};

const SHADOW: TextSpec = {
  key: 'shadow',
  label: '그림자',
  parse: parseCssText,
  tokenKind: 'string',
};

const FONT_FIELDS: TextSpec[] = [
  { key: 'fontFamily', label: '글꼴', parse: parseCssText, tokenKind: 'string' },
  { key: 'fontSize', label: '글자 크기', parse: length, tokenKind: 'length' },
  {
    key: 'fontWeight',
    label: '글자 굵기',
    parse: (text) => parseNumber(text, { min: 1, max: 1000 }),
    tokenKind: 'unitless',
  },
  { key: 'lineHeight', label: '줄 높이', parse: length, tokenKind: 'unitless' },
  { key: 'letterSpacing', label: '자간', parse: number, tokenKind: 'length' },
];

const TEXT_ALIGN: SelectSpec = {
  key: 'textAlign',
  label: '글자 정렬',
  options: [
    { value: '', label: '기본' },
    { value: 'left', label: '왼쪽' },
    { value: 'center', label: '가운데' },
    { value: 'right', label: '오른쪽' },
  ],
};

/** The label of the style field for `key` (also the token panel's usage list); undefined for a key with no field. */
export const styleFieldLabel = (key: string): string | undefined =>
  [...POSITION, ...TEXT_FIELDS, BORDER_STYLE, OPACITY, SHADOW, ...FONT_FIELDS, TEXT_ALIGN].find(
    (spec) => spec.key === key,
  )?.label;

/** The variant a component original's node is edited in (desktop, no state). */
export interface VariantEdit {
  /** The component's axes, in order. */
  variants: readonly VariantDef[];
  /** The chosen options; an axis left out is shown in its default option. */
  choice: VariantTarget;
  /** The axis of `choice` whose option layer edits go into. */
  axis: string;
}

/** The option `edit` draws on `axis`: the chosen one when valid, else the default (as the canvas does). */
const optionOn = (edit: VariantEdit, axis: VariantDef): string => {
  const value = Object.hasOwn(edit.choice, axis.name) ? edit.choice[axis.name] : undefined;
  return isVariantValue(axis, value) ? value : axis.default;
};

/**
 * The base style with the layer of every axis's option merged over it, in
 * axis order (an axis not chosen: its default), as the canvas draws the
 * original and as an instance choosing those options looks.
 */
export const variantEditStyle = (node: CanvasNode, edit: VariantEdit): Style =>
  variantStyleOf(node, edit.variants, (axis) => optionOn(edit, axis));

/**
 * For each style key the layer of `edit.axis` cannot show because an axis
 * after it (in axis order) sets that key in its option's layer to another
 * value: the sentence naming the last such axis and option.
 */
function shadowNotes(node: CanvasNode, edit: VariantEdit): Map<StyleKey, string> {
  const notes = new Map<StyleKey, string>();
  const index = edit.variants.findIndex((axis) => axis.name === edit.axis);
  const own = edit.variants[index];
  if (own === undefined) return notes;
  const written = node.variantStyles?.[own.name]?.[optionOn(edit, own)] ?? {};
  for (const axis of edit.variants.slice(index + 1)) {
    const option = optionOn(edit, axis);
    const layer = node.variantStyles?.[axis.name]?.[option] ?? {};
    for (const [key, value] of Object.entries(layer) as [StyleKey, unknown][]) {
      if (written[key] !== undefined && sameValue(written[key], value)) continue;
      notes.set(key, `다른 변형(${axis.name}=${option})이 이 값을 덮습니다`);
    }
  }
  return notes;
}

export function StyleSection({
  node,
  breakpoint,
  state = null,
  variant = null,
  inFreeParent,
  outside = false,
  tokens,
  dispatch,
}: {
  node: CanvasNode;
  breakpoint: Breakpoint;
  /** The state tab: its layer is shown over the base style and edited. Desktop only. */
  state?: InteractionState | null;
  /** The variant whose option layer is edited, over the base style. Never with a state. */
  variant?: VariantEdit | null;
  /** The parent places children by x / y. */
  inFreeParent: boolean;
  /** The node is drawn outside its free parent (see isOutsideFreeParent). */
  outside?: boolean;
  tokens: CanvasDocument['tokens'];
  dispatch: (op: Op) => void;
}) {
  const option =
    variant !== null && Object.hasOwn(variant.choice, variant.axis)
      ? variant.choice[variant.axis]
      : undefined;
  const shadowed = variant === null ? new Map<StyleKey, string>() : shadowNotes(node, variant);
  const style =
    variant !== null
      ? variantEditStyle(node, variant)
      : state === null
        ? effectiveStyle(node, breakpoint)
        : stateStyle(node, state);
  const layer =
    variant !== null && option !== undefined
      ? node.variantStyles?.[variant.axis]?.[option]
      : state !== null
        ? node.states?.[state]
        : breakpoint === 'desktop'
          ? undefined
          : node.responsive?.[breakpoint];
  const opFor = (patch: Patch<Style>): Op =>
    variant !== null && option !== undefined
      ? { t: 'setStyle', id: node.id, variant: { axis: variant.axis, option }, patch }
      : state === null
        ? styleOpAt(node.id, breakpoint, patch)
        : stateStyleOp(node.id, state, patch);
  /** A layer of its own over the base style (state or variant): marked 덮어씀. */
  const layered = state !== null || variant !== null;
  const set = (key: StyleKey, value: unknown) => {
    if (sameValue(value, style[key])) return;
    dispatch(opFor({ [key]: value } as Patch<Style>));
  };
  /**
   * Marks a field whose value comes from this breakpoint's, state's or
   * option's own layer, with its reset; and one whose option value another
   * variant wins over.
   */
  const override = (key: StyleKey) => ({
    ...(layer?.[key] !== undefined && {
      overridden: true,
      onReset: () => dispatch(opFor({ [key]: null } as Patch<Style>)),
      ...(layered && { overrideNote: '덮어씀' }),
      ...(!layered && breakpoint !== 'desktop' && { overrideNote: breakpointNote(breakpoint) }),
    }),
    ...(shadowed.has(key) && { note: shadowed.get(key) as string }),
  });
  /** Where a typed value goes: a value not confirmed when this changes goes to the old one. */
  const target =
    variant !== null && option !== undefined
      ? `variant:${variant.axis}:${option}`
      : (state ?? breakpoint);

  const textField = (spec: TextSpec) => (
    <ValueField
      key={spec.key}
      field={`style.${spec.key}`}
      label={spec.label}
      value={style[spec.key]}
      parse={spec.parse}
      tokens={tokens}
      onChange={(value) => set(spec.key, value)}
      target={target}
      // On a state tab or a variant a binding shown from the base style cannot be removed from here.
      bindReadOnly={layered && layer?.[spec.key] === undefined}
      {...(spec.tokenKind !== undefined && { tokenKind: spec.tokenKind })}
      {...override(spec.key)}
    />
  );
  const selectField = (spec: SelectSpec) => (
    <SelectField
      key={spec.key}
      field={`style.${spec.key}`}
      label={spec.label}
      value={String(style[spec.key] ?? '')}
      options={spec.options}
      onChange={(value) => set(spec.key, value === '' ? null : value)}
      {...override(spec.key)}
    />
  );

  return (
    <section className={styles.section} aria-labelledby="inspector-style-title">
      <h3 id="inspector-style-title" className={styles.sectionTitle}>
        스타일
      </h3>
      {inFreeParent && POSITION.map(textField)}
      {inFreeParent && outside && (
        <p role="status" className={styles.outsideWarning} data-testid="outside-parent-warning">
          {outsideParentText(breakpoint)}
        </p>
      )}
      {TEXT_FIELDS.map(textField)}
      {selectField(BORDER_STYLE)}
      {textField(OPACITY)}
      {textField(SHADOW)}
      {FONT_FIELDS.map(textField)}
      {selectField(TEXT_ALIGN)}
    </section>
  );
}
