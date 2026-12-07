// 컴포넌트로 만들기 and 분리, as pure functions of the document: what the
// dialog offers to expose, its default and checked names, why the action is
// blocked, and the Korean sentence for an OpError the plan functions throw.
import type { PaletteEntry, PalettePropSpec } from '@linkly/canvas-runtime/protocol';
import {
  OpError,
  type CanvasDocument,
  type CanvasNode,
  type NodeId,
  type OpErrorCode,
  type PropField,
} from '@linkly/ir';
import { isBind, isToken } from '../inspector/fields';
import { HANDLER_ERROR, parseHandler, REQUIRED_ERROR } from '../inspector/parse';
import { isEffectivelyLocked, nodeLabel } from '../model/nodeModel';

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

function preview(value: unknown): string {
  const chars = [...(value === undefined ? '' : String(value)).replace(/\s+/g, ' ').trim()];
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

const componentNameTaken = (doc: CanvasDocument, name: string): boolean =>
  Object.values(doc.components).some((component) => component.name === name);

/**
 * The name the dialog starts with: one node's label in PascalCase (else
 * "Component"), with 2, 3, … added while a component already has it.
 */
export function defaultComponentName(doc: CanvasDocument, ids: readonly NodeId[]): string {
  const only = ids.length === 1 ? doc.nodes[ids[0] as NodeId] : undefined;
  const base = (only && toPascalCase(nodeLabel(only, doc.components))) || 'Component';
  return uniqueName(base, (name) => componentNameTaken(doc, name));
}

export const COMPONENT_NAME_ERROR = '영문 대문자로 시작하고 영문·숫자만 쓰세요';
export const DUPLICATE_COMPONENT_ERROR = '같은 이름의 컴포넌트가 있습니다';
export const DUPLICATE_PROP_ERROR = '같은 이름이 이미 있습니다';

/** Why `name` cannot name a new component, or null when it can. */
export function componentNameError(doc: CanvasDocument, name: string): string | null {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) return COMPONENT_NAME_ERROR;
  return componentNameTaken(doc, name) ? DUPLICATE_COMPONENT_ERROR : null;
}

/** Why `name` cannot be an exposed prop's name (a JS identifier, unique), or null. */
export function propNameError(name: string, others: readonly string[]): string | null {
  if (name === '') return REQUIRED_ERROR;
  // parseHandler trims; a prop name is used as typed, so spaces are an error here.
  if (name.trim() !== name) return HANDLER_ERROR;
  const parsed = parseHandler(name);
  if (!parsed.ok) return parsed.error;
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
 * component, which the IR refuses to expose).
 */
export function collectExposeCandidates(
  doc: CanvasDocument,
  ids: readonly NodeId[],
  palette: readonly PaletteEntry[] | null,
): ExposeCandidate[] {
  const out: ExposeCandidate[] = [];
  const names = new Set<string>();
  for (const node of subtreeNodes(doc, ids)) {
    const label = nodeLabel(node, doc.components);
    const stem = toCamelCase(label) || toCamelCase(node.kind) || 'value';
    const add = (field: PropField, valueLabel: string, value: unknown, suffix: string) => {
      const defaultName = uniqueName(`${stem}${suffix}`, (name) => names.has(name));
      names.add(defaultName);
      out.push({
        node: node.id,
        field,
        label: `${label} · ${valueLabel}`,
        preview: preview(value),
        defaultName,
      });
    };
    if (node.kind === 'text') add('text', '글자', node.text, 'Text');
    const entry = findPackEntry(node, palette);
    for (const [prop, spec] of Object.entries(entry?.props ?? {})) {
      const value = node.props[prop];
      if (!EXPOSABLE_PACK_TYPES.has(spec.type) || !isFixed(value)) continue;
      const shown = value ?? ('default' in spec ? spec.default : undefined);
      add(`props.${prop}`, spec.label ?? prop, shown, toPascalCase(prop) || 'Prop');
    }
    for (const { key, label: valueLabel, suffix } of STYLE_CANDIDATES) {
      const value = node.style[key];
      if (value !== undefined && isFixed(value)) add(`style.${key}`, valueLabel, value, suffix);
    }
  }
  return out;
}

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
  if (ids.some((id) => getParent(id) === undefined)) {
    return '페이지 맨 바깥 요소는 컴포넌트로 만들 수 없습니다';
  }
  if (ids.some((id) => isEffectivelyLocked(doc.nodes, getParent, id))) {
    return '잠긴 노드가 있습니다';
  }
  return null;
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
  if (getParent(id) === undefined) return '페이지 맨 바깥 요소는 분리할 수 없습니다';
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
};

/** The Korean sentence for `error`; `fallback` with the raw message for anything else. */
export function errorText(error: unknown, fallback: string): ErrorText {
  if (error instanceof OpError) {
    const message = OP_ERROR_TEXT[error.code];
    if (message !== undefined) return { message };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return { message: fallback, detail };
}
