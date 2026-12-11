// 컴포넌트로 만들기 and 분리, as pure functions of the document: what the
// dialog offers to expose, its default and checked names, why the action is
// blocked, and the Korean sentence for an OpError the plan functions throw.
import type { PaletteEntry, PalettePropSpec } from '@linkly/canvas-runtime/protocol';
// The names subpath only: the main entry pulls in TypeScript.
import { byCodeUnit, pageComponentName } from '@linkly/codegen/names';
import {
  componentNamedLike,
  isValidPropName,
  OpError,
  type CanvasDocument,
  type CanvasNode,
  type NodeId,
  type OpErrorCode,
  type Page,
  type PropField,
  type Style,
} from '@linkly/ir';
import { isBind, isToken } from '../inspector/fields';
import { HANDLER_ERROR, parseHandler, REQUIRED_ERROR } from '../inspector/parse';
import { isEffectivelyLocked, nodeLabel } from '../model/nodeModel';
import { packComponentNames, packManifest } from './packManifests';

type GetParent = (id: NodeId) => NodeId | undefined;

/** A value inside the selection that the new component may let its instances change. */
export interface ExposeCandidate {
  node: NodeId;
  field: PropField;
  /** "노드 이름 · 값 종류". */
  label: string;
  /** The value now, shortened: tells apart nodes with the same label (three "Text · 글자"). */
  preview: string;
  /** A JS identifier, unique among the candidates. */
  defaultName: string;
}

const PREVIEW_MAX = 24;

/** A value as the user reads it: "토큰 <name>" for a token, "데이터 <path>" for a binding. */
function shownValue(value: unknown): string {
  if (value === undefined) return '';
  if (isToken(value)) return `토큰 ${value.token}`;
  if (isBind(value)) return `데이터 ${value.bind}`;
  return String(value);
}

/** `value` as one line of at most 24 characters (an ellipsis when cut); "" for undefined. */
export function preview(value: unknown): string {
  const chars = [...shownValue(value).replace(/\s+/g, ' ').trim()];
  return chars.length > PREVIEW_MAX ? `${chars.slice(0, PREVIEW_MAX).join('')}…` : chars.join('');
}

/** Pack prop types an instance override can edit (event, data and slot cannot be exposed). */
const EXPOSABLE_PACK_TYPES = new Set<PalettePropSpec['type']>([
  'text',
  'enum',
  'boolean',
  'number',
]);

const STYLE_CANDIDATES = [
  { key: 'background', label: '배경색', suffix: 'Background' },
  { key: 'color', label: '글자색', suffix: 'Color' },
] as const;

/** A fixed value: not a design token, not a data binding (T3.1b codegen cannot pass those). */
const isFixed = (value: unknown): boolean => !isToken(value) && !isBind(value);

/** ASCII words of `text`, so a Korean or punctuated label still yields an identifier part. */
const words = (text: string): string[] => text.split(/[^A-Za-z0-9]+/).filter((word) => word !== '');

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** "user row 2" → "UserRow2"; leading digits are dropped; "" when nothing ASCII is left. */
export function toPascalCase(text: string): string {
  return capitalize(
    words(text)
      .map(capitalize)
      .join('')
      .replace(/^[0-9]+/, ''),
  );
}

/** "User row" → "userRow"; "" when nothing ASCII is left. */
export function toCamelCase(text: string): string {
  const pascal = toPascalCase(text);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/** `base`, or `base2`, `base3`, … : the first one `taken` does not have. */
export function uniqueName(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${base}${n}`;
    if (!taken(name)) return name;
  }
}

// Names compare without case: each becomes a folder or file name, and macOS
// and Windows fold case (the IR's componentNamedLike does the same).
const fold = (name: string): string => name.toLowerCase();

/**
 * The names a page's file declares, folded: the page component and its
 * `<Page>View` / `<Page>ViewProps` (the code generator's rule and page order).
 */
const pageFileNames = (doc: CanvasDocument): Set<string> =>
  new Set(
    Object.keys(doc.pages)
      .sort(byCodeUnit)
      .flatMap((key, index) => {
        const name = pageComponentName((doc.pages[key] as Page).name, index + 1);
        return [name, `${name}View`, `${name}ViewProps`].map(fold);
      }),
  );

/** The pack component names generated code imports, folded; from the manifests, so known before the runtime is. */
const FOLDED_PACK_NAMES: ReadonlySet<string> = new Set(packComponentNames.map(fold));

/**
 * The name the dialog starts with: one node's label in PascalCase (else
 * "Component"), with 2, 3, … added while componentNameError refuses it.
 */
export function defaultComponentName(doc: CanvasDocument, ids: readonly NodeId[]): string {
  const only = ids.length === 1 ? doc.nodes[ids[0] as NodeId] : undefined;
  const base = (only && toPascalCase(nodeLabel(only, doc.components))) || 'Component';
  return uniqueName(base, (name) => componentNameError(doc, name) !== null);
}

export const COMPONENT_NAME_ERROR = '영문 대문자로 시작하고 영문·숫자만 쓰세요';
export const DUPLICATE_COMPONENT_ERROR = '같은 이름의 컴포넌트가 있습니다';
export const PAGE_NAME_CLASH_ERROR = '페이지 이름과 겹칩니다';
export const PACK_NAME_CLASH_ERROR = 'UI 키트 컴포넌트 이름과 겹칩니다';
export const DUPLICATE_PROP_ERROR = '같은 이름이 이미 있습니다';
export const RESERVED_PROP_ERROR = '예약된 이름이라 쓸 수 없습니다';
export const TOKEN_NAME_ERROR =
  '영문 소문자·숫자를 . 이나 - 하나로 이어 64자 이하로 쓰세요 (예: color.primary)';
export const DUPLICATE_TOKEN_ERROR = '같은 이름의 토큰이 있습니다';

/**
 * Why `name` cannot name a new component (or component `exceptId`, when
 * renaming it), or null when it can: not PascalCase, another component's
 * name, or a name generated code already declares in a page file or imports
 * from a pack (COMPONENT_NAME_COLLISION), each compared without case.
 */
export function componentNameError(
  doc: CanvasDocument,
  name: string,
  exceptId?: string,
): string | null {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) return COMPONENT_NAME_ERROR;
  if (componentNamedLike(doc, name, exceptId) !== undefined) return DUPLICATE_COMPONENT_ERROR;
  if (pageFileNames(doc).has(fold(name))) return PAGE_NAME_CLASH_ERROR;
  return FOLDED_PACK_NAMES.has(fold(name)) ? PACK_NAME_CLASH_ERROR : null;
}

/**
 * Why `name` cannot be an exposed prop's name, or null: a JS identifier the
 * IR accepts as a prop name (isValidPropName: no reserved word, key, ref or
 * Object.prototype member), unique among `others`. Every field that takes a
 * component prop name checks it here.
 */
export function propNameError(name: string, others: readonly string[]): string | null {
  if (name === '') return REQUIRED_ERROR;
  // parseHandler trims; a prop name is used as typed, so spaces are an error here.
  if (name.trim() !== name) return HANDLER_ERROR;
  const parsed = parseHandler(name);
  if (!parsed.ok && parsed.error === HANDLER_ERROR) return HANDLER_ERROR;
  if (!isValidPropName(name)) return RESERVED_PROP_ERROR;
  return others.includes(name) ? DUPLICATE_PROP_ERROR : null;
}

const findPackEntry = (
  node: CanvasNode,
  palette: readonly PaletteEntry[] | null,
): PaletteEntry | undefined => {
  const component = node.component;
  if (node.kind !== 'instance' || component?.source !== 'pack') return undefined;
  return palette?.find((entry) => entry.pack === component.pack && entry.name === component.name);
};

/**
 * What value `field` of `node` is called: 글자 for a text node's text, the
 * pack prop's label (else its name), 배경색 / 글자색, else the field itself.
 */
function fieldLabel(
  node: CanvasNode,
  field: PropField,
  palette: readonly PaletteEntry[] | null,
): string {
  if (field === 'text') return '글자';
  if (field.startsWith('props.')) {
    const prop = field.slice(6);
    return findPackEntry(node, palette)?.props[prop]?.label ?? prop;
  }
  return STYLE_CANDIDATES.find(({ key }) => `style.${key}` === field)?.label ?? field;
}

/**
 * "노드 이름 · 값 종류" for an exposed value, the rule the dialog's
 * candidate rows use; "(없는 노드) · …" when the target node is gone.
 */
export function targetLabel(
  doc: CanvasDocument,
  target: { node: NodeId; field: PropField },
  palette: readonly PaletteEntry[] | null,
): string {
  const node = doc.nodes[target.node];
  if (node === undefined) return `(없는 노드) · ${target.field}`;
  return `${nodeLabel(node, doc.components)} · ${fieldLabel(node, target.field, palette)}`;
}

/** Every node under the page roots, in document (pre-)order → its position. */
function documentOrder(doc: CanvasDocument): Map<NodeId, number> {
  const order = new Map<NodeId, number>();
  const stack = Object.values(doc.pages)
    .map((page) => page.root)
    .reverse();
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = doc.nodes[id];
    if (node === undefined || order.has(id)) continue;
    order.set(id, order.size);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as NodeId);
  }
  return order;
}

/**
 * `ids` in document order (not selection order: a Shift-click range is
 * selected bottom up), each followed by its descendants, depth first; unknown
 * ids and repeats are skipped.
 */
function subtreeNodes(doc: CanvasDocument, ids: readonly NodeId[]): CanvasNode[] {
  const order = documentOrder(doc);
  const position = (id: NodeId) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const sorted = [...ids].sort((a, b) => position(a) - position(b));
  const out: CanvasNode[] = [];
  const seen = new Set<NodeId>();
  const visit = (id: NodeId): void => {
    const node = doc.nodes[id];
    if (node === undefined || seen.has(id)) return;
    seen.add(id);
    out.push(node);
    for (const child of node.children) visit(child);
  };
  for (const id of sorted) visit(id);
  return out;
}

/**
 * What the dialog lists under "밖에서 바꿀 수 있는 값", for the nodes `ids`
 * and everything inside them, in that order: a text node's text, a pack
 * instance's text / enum / boolean / number props (from `palette`), and any
 * node's own background and color when set. Token and binding values are left
 * out. A local instance offers no props (its props are overrides of its own
 * component, which the IR refuses to expose). Left out too, because the code
 * generator refuses them in a component (UNSUPPORTED_IN_COMPONENT): a style
 * key the node also sets in a state or breakpoint layer, and any style of a
 * pack instance whose manifest styles it through className.
 */
export function collectExposeCandidates(
  doc: CanvasDocument,
  ids: readonly NodeId[],
  palette: readonly PaletteEntry[] | null,
): ExposeCandidate[] {
  const out: ExposeCandidate[] = [];
  const names = new Set<string>();
  for (const node of subtreeNodes(doc, ids)) {
    const layers = [...Object.values(node.states ?? {}), ...Object.values(node.responsive ?? {})];
    const inLayer = (key: keyof Style) => layers.some((layer) => layer?.[key] !== undefined);
    const pack = node.component?.source === 'pack' ? node.component : undefined;
    const styledByClassName =
      pack !== undefined && packManifest(pack.pack, pack.name)?.style.target === 'className';
    const label = nodeLabel(node, doc.components);
    const stem = toCamelCase(label) || toCamelCase(node.kind) || 'value';
    const add = (field: PropField, value: unknown, suffix: string) => {
      const defaultName = uniqueName(`${stem}${suffix}`, (name) => names.has(name));
      names.add(defaultName);
      out.push({
        node: node.id,
        field,
        label: `${label} · ${fieldLabel(node, field, palette)}`,
        preview: preview(value),
        defaultName,
      });
    };
    if (node.kind === 'text') add('text', node.text, 'Text');
    const entry = findPackEntry(node, palette);
    for (const [prop, spec] of Object.entries(entry?.props ?? {})) {
      const value = node.props[prop];
      if (!EXPOSABLE_PACK_TYPES.has(spec.type) || !isFixed(value)) continue;
      const shown = value ?? ('default' in spec ? spec.default : undefined);
      add(`props.${prop}`, shown, toPascalCase(prop) || 'Prop');
    }
    for (const { key, suffix } of STYLE_CANDIDATES) {
      const value = node.style[key];
      if (value === undefined || !isFixed(value) || styledByClassName || inLayer(key)) continue;
      add(`style.${key}`, value, suffix);
    }
  }
  return out;
}

/** Why a node with no parent cannot be `verb`: a component original's top node, or the page's outermost one. */
const rootReason = (doc: CanvasDocument, id: NodeId, verb: string): string =>
  Object.values(doc.components).some((component) => component.root === id)
    ? `원본의 맨 위 요소는 ${verb} 수 없습니다`
    : `페이지 맨 바깥 요소는 ${verb} 수 없습니다`;

/**
 * Why the selection cannot become a component, or null when the dialog may
 * open. Nodes that are not siblings are not refused here: the dialog says why.
 */
export function extractBlockReason(
  doc: CanvasDocument,
  selected: readonly NodeId[],
  getParent: GetParent,
  editingAllowed: boolean,
): string | null {
  if (!editingAllowed) return '프로젝트를 불러오는 동안에는 만들 수 없습니다';
  const ids = selected.filter((id) => doc.nodes[id] !== undefined);
  if (ids.length === 0) return '선택한 요소가 없습니다';
  const root = ids.find((id) => getParent(id) === undefined);
  if (root !== undefined) return rootReason(doc, root, '컴포넌트로 만들');
  if (ids.some((id) => isEffectivelyLocked(doc.nodes, getParent, id))) {
    return '잠긴 노드가 있습니다';
  }
  if (subtreeNodes(doc, ids).some(hasEventOrBinding)) return EVENT_OR_BINDING_ERROR;
  return null;
}

export const EVENT_OR_BINDING_ERROR =
  '이벤트나 데이터 연결이 있는 요소는 아직 컴포넌트로 만들 수 없습니다';

/**
 * An event handler, or a data binding in a prop or a style (base, breakpoint
 * or state layer): the code generator cannot put these in a component yet (T3.6).
 */
function hasEventOrBinding(node: CanvasNode): boolean {
  if (Object.keys(node.events ?? {}).length > 0) return true;
  const styles = [
    node.style,
    ...Object.values(node.responsive ?? {}),
    ...Object.values(node.states ?? {}),
  ];
  return (
    Object.values(node.props).some(isBind) ||
    styles.some((style) => Object.values(style ?? {}).some(isBind))
  );
}

/** The local component `node` is an instance of, if it is one and the component exists. */
export function localComponent(doc: CanvasDocument, node: CanvasNode | undefined) {
  if (node?.kind !== 'instance' || node.component?.source !== 'local') return undefined;
  return doc.components[node.component.id];
}

/** Why local instance `id` cannot be detached now, or null. */
export function detachBlockReason(
  doc: CanvasDocument,
  id: NodeId,
  getParent: GetParent,
  editingAllowed: boolean,
): string | null {
  if (!editingAllowed) return '프로젝트를 불러오는 동안에는 분리할 수 없습니다';
  if (localComponent(doc, doc.nodes[id]) === undefined)
    return '로컬 컴포넌트의 인스턴스가 아닙니다';
  if (getParent(id) === undefined) return rootReason(doc, id, '분리할');
  if (isEffectivelyLocked(doc.nodes, getParent, id)) return '잠긴 노드입니다';
  return null;
}

/** What the dialog shows for a failed plan or dispatch: one sentence, plus the raw message when it is not one of ours. */
export interface ErrorText {
  message: string;
  detail?: string;
}

const OP_ERROR_TEXT: Partial<Record<OpErrorCode, string>> = {
  NOT_SIBLINGS: '같은 부모 안에 나란히 있는 노드만 묶을 수 있습니다',
  LOCKED: '잠긴 노드가 있습니다',
  DUPLICATE_NAME: DUPLICATE_COMPONENT_ERROR,
  COMPONENT_CYCLE: '컴포넌트가 자기 자신을 포함하게 됩니다',
  PROP_TARGET_IN_USE: '다른 컴포넌트가 밖으로 내보낸 값을 담은 노드는 옮길 수 없습니다',
  UNKNOWN_INSTANCE_PROP: '컴포넌트가 내보내지 않은 값은 고칠 수 없습니다',
  HAS_VARIANT_STYLES: '변형별 스타일이 있는 노드는 새 컴포넌트로 묶을 수 없습니다',
  UNKNOWN_VARIANT: '컴포넌트에 없는 변형입니다',
  UNKNOWN_VARIANT_VALUE: '컴포넌트에 없는 변형 옵션은 고를 수 없습니다',
  TOO_MANY_VARIANT_COMBINATIONS:
    '한 요소에 스타일을 준 축들의 옵션 조합이 64개를 넘습니다. 다른 축의 변형 스타일을 줄이세요',
  TOKEN_NOT_FOUND: '없는 토큰입니다',
  TOKEN_IN_USE: '쓰는 곳이 있는 토큰은 지울 수 없습니다',
  TOKEN_TYPE_IN_USE: '쓰는 곳이 있는 토큰은 종류를 바꿀 수 없습니다',
  INVALID_TOKEN_NAME: TOKEN_NAME_ERROR,
  TOKEN_NAME_COLLISION: '다른 토큰과 CSS 변수 이름이 겹칩니다 (. 과 - 는 같게 취급됩니다)',
};

/** Like errorText, but DUPLICATE_NAME (and every other code) reads as being about a token. */
export function tokenErrorText(error: unknown, fallback: string): ErrorText {
  if (error instanceof OpError && error.code === 'DUPLICATE_NAME') {
    return { message: DUPLICATE_TOKEN_ERROR };
  }
  return errorText(error, fallback);
}

/** The Korean sentence for `error`; `fallback` with the raw message for anything else. */
export function errorText(error: unknown, fallback: string): ErrorText {
  if (error instanceof OpError) {
    const message = OP_ERROR_TEXT[error.code];
    if (message !== undefined) return { message };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return { message: fallback, detail };
}
