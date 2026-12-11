import type {
  Breakpoint,
  CanvasDocument,
  CanvasNode,
  InteractionState,
  Op,
  Patch,
  Style,
} from '@linkly/ir';
import { effectiveStyle, stateStyle, stateStyleOp, styleOpAt } from '../model/nodeModel';
import { SelectField, ValueField, type Option, type TokenKind } from './fields';
import { parseColor, parseNumber, parseSize, sameValue, type Parsed } from './parse';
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

const POSITION: TextSpec[] = [
  { key: 'x', label: 'X', parse: number },
  { key: 'y', label: 'Y', parse: number },
];

const TEXT_FIELDS: TextSpec[] = [
  { key: 'width', label: '너비', parse: parseSize },
  { key: 'height', label: '높이', parse: parseSize },
  { key: 'paddingTop', label: '안쪽 여백 위', parse: length, tokenKind: 'number' },
  { key: 'paddingRight', label: '안쪽 여백 오른쪽', parse: length, tokenKind: 'number' },
  { key: 'paddingBottom', label: '안쪽 여백 아래', parse: length, tokenKind: 'number' },
  { key: 'paddingLeft', label: '안쪽 여백 왼쪽', parse: length, tokenKind: 'number' },
  { key: 'background', label: '배경색', parse: parseColor, tokenKind: 'color' },
  { key: 'color', label: '글자색', parse: parseColor, tokenKind: 'color' },
  { key: 'borderColor', label: '테두리 색', parse: parseColor, tokenKind: 'color' },
  { key: 'borderWidth', label: '테두리 두께', parse: length, tokenKind: 'number' },
  { key: 'borderRadius', label: '모서리 둥글기', parse: length, tokenKind: 'number' },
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

const FONT_FIELDS: TextSpec[] = [
  { key: 'fontSize', label: '글자 크기', parse: length, tokenKind: 'number' },
  {
    key: 'fontWeight',
    label: '글자 굵기',
    parse: (text) => parseNumber(text, { min: 1, max: 1000 }),
    tokenKind: 'number',
  },
  { key: 'lineHeight', label: '줄 높이', parse: length, tokenKind: 'number' },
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

export function StyleSection({
  node,
  breakpoint,
  state = null,
  inFreeParent,
  tokens,
  dispatch,
}: {
  node: CanvasNode;
  breakpoint: Breakpoint;
  /** The state tab: its layer is shown over the base style and edited. Desktop only. */
  state?: InteractionState | null;
  /** The parent places children by x / y. */
  inFreeParent: boolean;
  tokens: CanvasDocument['tokens'];
  dispatch: (op: Op) => void;
}) {
  const style = state === null ? effectiveStyle(node, breakpoint) : stateStyle(node, state);
  const layer =
    state !== null
      ? node.states?.[state]
      : breakpoint === 'desktop'
        ? undefined
        : node.responsive?.[breakpoint];
  const opFor = (patch: Patch<Style>) =>
    state === null ? styleOpAt(node.id, breakpoint, patch) : stateStyleOp(node.id, state, patch);
  const set = (key: StyleKey, value: unknown) => {
    if (sameValue(value, style[key])) return;
    dispatch(opFor({ [key]: value } as Patch<Style>));
  };
  /** Marks a field whose value comes from this breakpoint's or state's own layer, with its reset. */
  const override = (key: StyleKey) =>
    layer?.[key] === undefined
      ? {}
      : {
          overridden: true,
          onReset: () => dispatch(opFor({ [key]: null } as Patch<Style>)),
          ...(state !== null && { overrideNote: '덮어씀' }),
        };

  const textField = (spec: TextSpec) => (
    <ValueField
      key={spec.key}
      field={`style.${spec.key}`}
      label={spec.label}
      value={style[spec.key]}
      parse={spec.parse}
      tokens={tokens}
      onChange={(value) => set(spec.key, value)}
      target={state ?? breakpoint}
      // On a state tab a binding shown from the base style cannot be removed from here.
      bindReadOnly={state !== null && layer?.[spec.key] === undefined}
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
      {TEXT_FIELDS.map(textField)}
      {selectField(BORDER_STYLE)}
      {textField(OPACITY)}
      {FONT_FIELDS.map(textField)}
      {selectField(TEXT_ALIGN)}
    </section>
  );
}
