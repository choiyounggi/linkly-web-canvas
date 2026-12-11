// The token panel as pure functions of the document: which group a token is
// shown in, how its value reads and parses, why a name is refused, and the
// "<페이지> · <레이어> · <칸>" lines of the places it is used.
import { byCodeUnit } from '@linkly/codegen/names';
import {
  describeTokenUsages,
  isValidTokenName,
  tokenNameClash,
  tokenVarName,
  type CanvasDocument,
  type NodeId,
  type TokenValue,
} from '@linkly/ir';
import { DUPLICATE_TOKEN_ERROR, TOKEN_NAME_ERROR } from '../components/componentModel';
import { LAYOUT_TOKEN_LABELS } from '../inspector/LayoutSection';
import {
  NUMBER_ERROR,
  parseColor,
  parseCssText,
  parseNumber,
  REQUIRED_ERROR,
  type Parsed,
} from '../inspector/parse';
import { styleFieldLabel } from '../inspector/StyleSection';
import { nodeLabel } from '../model/nodeModel';
import { PAGE_SURFACE, type Surface } from '../store';

export type TokenGroupId = 'color' | 'space' | 'radius' | 'font' | 'shadow' | 'other';

export interface TokenGroupDef {
  id: TokenGroupId;
  label: string;
  /** What a new token's name starts with when added from this group. */
  prefix: string;
  /** The kind a new token of this group starts as. */
  kind: TokenKindChoice;
}

export const TOKEN_GROUPS: readonly TokenGroupDef[] = [
  { id: 'color', label: '색', prefix: 'color.', kind: 'color' },
  { id: 'space', label: '간격', prefix: 'space.', kind: 'number-px' },
  { id: 'radius', label: '반경', prefix: 'radius.', kind: 'number-px' },
  { id: 'font', label: '글꼴', prefix: 'font.', kind: 'string' },
  { id: 'shadow', label: '그림자', prefix: 'shadow.', kind: 'string' },
  { id: 'other', label: '기타', prefix: '', kind: 'string' },
];

/**
 * Color tokens are 색 whatever their name; then `space.` / `spacing.` number
 * tokens are 간격, and `radius.`, `font.` and `shadow.` names go to their
 * group; everything else is 기타.
 */
export function tokenGroupOf(name: string, token: TokenValue): TokenGroupId {
  if (token.type === 'color') return 'color';
  if (token.type === 'number' && (name.startsWith('space.') || name.startsWith('spacing.'))) {
    return 'space';
  }
  if (name.startsWith('radius.')) return 'radius';
  if (name.startsWith('font.')) return 'font';
  if (name.startsWith('shadow.')) return 'shadow';
  return 'other';
}

/** The groups that have tokens, in TOKEN_GROUPS order, each with its names in code-unit order. */
export function groupTokens(
  tokens: CanvasDocument['tokens'],
): { group: TokenGroupDef; names: string[] }[] {
  const names = Object.keys(tokens).sort(byCodeUnit);
  return TOKEN_GROUPS.map((group) => ({
    group,
    names: names.filter((name) => tokenGroupOf(name, tokens[name] as TokenValue) === group.id),
  })).filter(({ names: inGroup }) => inGroup.length > 0);
}

/** The 종류 select: a number token's unit is part of its kind. */
export type TokenKindChoice = 'color' | 'number-px' | 'number-none' | 'string';

export const TOKEN_KIND_OPTIONS: readonly { value: TokenKindChoice; label: string }[] = [
  { value: 'color', label: '색' },
  { value: 'number-px', label: '숫자 (px)' },
  { value: 'number-none', label: '숫자 (단위 없음)' },
  { value: 'string', label: '문자열' },
];

export const kindOf = (token: TokenValue): TokenKindChoice =>
  token.type === 'number' ? (token.unit === 'px' ? 'number-px' : 'number-none') : token.type;

/** The value as the panel shows it: `16px`, `1.5`, `#2357d9`, `Inter, sans-serif`. */
export const tokenValueText = (token: TokenValue): string =>
  token.type === 'number' && token.unit === 'px' ? `${token.value}px` : String(token.value);

/** The value as the value field holds it: a number without its unit. */
export const tokenInputText = (token: TokenValue): string => String(token.value);

/** `text` as a value of `kind`; every kind needs a value. */
export function parseTokenValue(kind: TokenKindChoice, text: string): Parsed<TokenValue> {
  const fail = (error: string): Parsed<TokenValue> => ({ ok: false, error });
  if (kind === 'color') {
    const parsed = parseColor(text);
    if (!parsed.ok) return parsed;
    return parsed.value === null
      ? fail(REQUIRED_ERROR)
      : { ok: true, value: { type: 'color', value: parsed.value } };
  }
  if (kind === 'string') {
    const parsed = parseCssText(text);
    if (!parsed.ok) return parsed;
    return parsed.value === null
      ? fail(REQUIRED_ERROR)
      : { ok: true, value: { type: 'string', value: parsed.value } };
  }
  const unit = kind === 'number-px' ? 'px' : 'none';
  // A unitless number does not take "px".
  if (unit === 'none' && text.trim().endsWith('px')) return fail(NUMBER_ERROR);
  const parsed = parseNumber(text);
  if (!parsed.ok) return parsed;
  return parsed.value === null
    ? fail(REQUIRED_ERROR)
    : { ok: true, value: { type: 'number', value: parsed.value, unit } };
}

/**
 * The token `token` becomes when its kind is switched to `kind`: the value
 * kept when it still parses (a px number to a unitless one, a color to a
 * string), else the kind's starting value.
 */
export function convertToken(token: TokenValue, kind: TokenKindChoice): TokenValue {
  const kept = parseTokenValue(kind, tokenInputText(token));
  return kept.ok ? kept.value : startValue(kind);
}

/** What a new token of `kind` holds before the user types a value. */
export function startValue(kind: TokenKindChoice): TokenValue {
  switch (kind) {
    case 'color':
      return { type: 'color', value: '#000000' };
    case 'number-px':
      return { type: 'number', value: 0, unit: 'px' };
    case 'number-none':
      return { type: 'number', value: 0, unit: 'none' };
    case 'string':
      return { type: 'string', value: 'inherit' };
  }
}

/**
 * Why `name` cannot name a token (token `except` keeps its own name when
 * renamed), or null: empty, outside the IR's rule, another token's name, or
 * the same CSS variable as another token.
 */
export function tokenNameError(
  tokens: CanvasDocument['tokens'],
  name: string,
  except?: string,
): string | null {
  if (name === '') return REQUIRED_ERROR;
  if (!isValidTokenName(name)) return TOKEN_NAME_ERROR;
  if (name !== except && Object.hasOwn(tokens, name)) return DUPLICATE_TOKEN_ERROR;
  const clash = tokenNameClash(tokens, name, except);
  if (clash !== undefined) return `${clash}와 CSS 변수 이름(${tokenVarName(name)})이 겹칩니다`;
  return null;
}

/** One place a token is used, as the delete dialog lists it. */
export interface TokenUsageLine {
  /** Unique per line: a node may use a token in more than one field. */
  id: string;
  nodeId: NodeId;
  /** The surface that shows the node: its page, or its component's original. */
  surface: Surface;
  /** The page's name, or "<컴포넌트 이름> 원본". */
  place: string;
  /** The node's layer name. */
  layer: string;
  /** The field: the inspector's label, with its layer (breakpoint, state, option) after it. */
  field: string;
}

const LAYER_LABELS: Record<string, string> = {
  tablet: '태블릿',
  mobile: '모바일',
  hover: '마우스 올림',
  active: '누름',
  focus: '포커스',
  disabled: '비활성',
};

/** The inspector's label for the field at `path` (e.g. ['states', 'hover', 'background'] → "배경색 (마우스 올림)"); the path itself when unknown. */
export function usageFieldLabel(path: readonly string[]): string {
  const [where, ...rest] = path;
  const key = rest.at(-1) ?? '';
  const raw = path.join('.');
  switch (where) {
    case 'style':
      return styleFieldLabel(key) ?? raw;
    case 'responsive':
    case 'states': {
      const label = styleFieldLabel(key);
      const layer = rest[0] ?? '';
      return label === undefined ? raw : `${label} (${LAYER_LABELS[layer] ?? layer})`;
    }
    case 'variantStyles': {
      const label = styleFieldLabel(key);
      return label === undefined ? raw : `${label} (${rest[0]}=${rest[1]})`;
    }
    case 'layout':
      return Object.hasOwn(LAYOUT_TOKEN_LABELS, key)
        ? LAYOUT_TOKEN_LABELS[key as keyof typeof LAYOUT_TOKEN_LABELS]
        : raw;
    case 'responsiveLayout': {
      if (!Object.hasOwn(LAYOUT_TOKEN_LABELS, key)) return raw;
      const layer = rest[0] ?? '';
      const label = LAYOUT_TOKEN_LABELS[key as keyof typeof LAYOUT_TOKEN_LABELS];
      return `${label} (${LAYER_LABELS[layer] ?? layer})`;
    }
    case 'props':
      return key;
    default:
      return raw;
  }
}

/** Every place token `name` is used, pages first, as lines for the delete dialog. */
export function tokenUsageLines(doc: CanvasDocument, name: string): TokenUsageLine[] {
  return describeTokenUsages(doc, name).map(({ nodeId, path, owner }) => {
    const node = doc.nodes[nodeId];
    return {
      id: `${nodeId}:${path.join('.')}`,
      nodeId,
      surface: owner.kind === 'page' ? PAGE_SURFACE : { kind: 'component', id: owner.id },
      place: owner.kind === 'page' ? owner.name : `${owner.name} 원본`,
      layer: node === undefined ? nodeId : nodeLabel(node, doc.components),
      field: usageFieldLabel(path),
    };
  });
}
