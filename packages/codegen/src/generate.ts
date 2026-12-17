import {
  bindRefOf,
  collectSubtree,
  findParent,
  isValidPropName,
  isVariantValue,
  styledAxes,
  styleSchema,
  variantStyleOf,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
  type ComponentPropDef,
  type ComponentRef,
  type NodeId,
  type PropField,
  type Style,
  type VariantDef,
} from '@linkly/ir';
import type { ComponentManifest, PropSpec, Registry } from '@linkly/registry';
import { compileNodeCss, cssVarName, StyleError } from '@linkly/style';
import ts from 'typescript';
import {
  addBinding,
  bindTypeNode,
  bindTypeOf,
  defaultOf,
  usesNode,
  type BindDefault,
  type BindTree,
  type BindType,
} from './bindings';
import { developerSource } from './developer';
import { CodegenError } from './errors';
import { inlineStyleOf, inlineStyleType, inlineStyleValue, jsonType } from './exposed';
import { commentStyleFor, withHeader } from './header';
import {
  byCodeUnit,
  camelCase,
  classNameFromMeta,
  createClassNamer,
  pageComponentName,
} from './names';
import { formatTsx, printNode, printStatements } from './print';
import { dataTypeOf } from './samples';
import { eventType, nativeEventType } from './signature';
import { isVoidTag, safeTag } from './tags';
import {
  fixedAttributeValue,
  literal,
  lookup,
  needsStringLiteral,
  propsAccess,
  refName,
  resolve,
  type Resolved,
} from './values';

const f = ts.factory;

export interface GeneratedFile {
  /** Relative to the project root, e.g. `src/pages/Login/Login.view.tsx`. */
  path: string;
  content: string;
  /**
   * `generated`: rewritten on every generation, starts with an lc-hash header.
   * `developer`: written only when missing, then owned by the developer.
   * `merged`: `package.json` only; missing dependencies are added to the one on disk.
   * `replaced`: `linkly.packs.json` only; no header (JSON), rewritten whatever is on disk.
   */
  kind: 'generated' | 'developer' | 'merged' | 'replaced';
}

export interface GeneratedPage {
  /** The page's component name, e.g. `Login` (the view is `LoginView`). */
  name: string;
  /** The page's four files, then the files of each local component it uses (see generatePage). */
  files: GeneratedFile[];
}

export interface GeneratePageOptions {
  registry: Pick<Registry, 'get'>;
}

/** A JSX tree whose component tags get their import names after the whole page is walked. */
type Tag = { kind: 'intrinsic'; name: string } | { kind: 'component'; key: string };
interface JsxElementDraft {
  type: 'element';
  tag: Tag;
  attrs: ts.JsxAttributeLike[];
  children: JsxDraft[];
}
type JsxDraft =
  | JsxElementDraft
  | { type: 'text'; text: string }
  | { type: 'comment'; text: string }
  | { type: 'expr'; expr: ts.Expression };

interface ImportUse {
  importPath: string;
  exportName: string;
  /** The first node (tree order) that uses it. */
  nodeId: NodeId;
}

/** A pack component the page renders, with the first node (tree order) that uses it. */
export interface PackUse {
  pack: string;
  manifest: ComponentManifest;
  nodeId: NodeId;
}

interface Context {
  doc: CanvasDocument;
  registry: Pick<Registry, 'get'>;
  namer: ReturnType<typeof createClassNamer>;
  /** Node id → class name, or null for a node without CSS. A node reached twice keeps its class. */
  classes: Map<NodeId, string | null>;
  /** Nodes of the component being generated that have variant styles, with their classes. */
  variantClasses: Map<NodeId, VariantClasses>;
  css: string[];
  imports: Map<string, ImportUse>;
  /** Pack components used, keyed by pack and name, in first-use order. */
  packUses: Map<string, PackUse>;
  /** Binding paths by top-level name, with the types each use needs. */
  binds: Map<string, BindTree>;
  /** Handler names → the node that first used them and their type. */
  handlers: Map<string, Handler>;
  /** Local components the file renders, by id, in first-use order. */
  locals: Map<string, LocalUse>;
  /** Set while generating a component's own file. */
  component: ComponentScope | undefined;
}

/** A local component a file renders, with the first node (tree order) that is an instance of it. */
export interface LocalUse {
  def: ComponentDef;
  nodeId: NodeId;
}

/** A node's classes per option combination of the axes it has variant styles on. */
interface VariantClasses {
  /** The axes the node has styles on, in definition order. */
  axes: VariantDef[];
  /** Options joined by NUL, in `axes` order → class name, or null when that CSS is empty. */
  table: Map<string, string | null>;
}

/** A node's class, or its classes by variant. */
type ClassRef = string | VariantClasses;

interface ComponentScope {
  def: ComponentDef;
  /** The component's exposed props by the node they target. */
  byNode: Map<NodeId, ComponentPropDef[]>;
}

const newContext = (
  doc: CanvasDocument,
  registry: Pick<Registry, 'get'>,
  component?: ComponentScope,
): Context => ({
  doc,
  registry,
  namer: createClassNamer(),
  classes: new Map(),
  variantClasses: new Map(),
  css: [],
  imports: new Map(),
  packUses: new Map(),
  binds: new Map(),
  handlers: new Map(),
  locals: new Map(),
  component,
});

const unsupported = (nodeId: NodeId, message: string): CodegenError =>
  new CodegenError('UNSUPPORTED_IN_COMPONENT', message, nodeId);

/** Where local component `name` lives: `@/components/<Name>/<Name>`. */
const componentImportPath = (name: string): string => `@/components/${name}/${name}`;

interface Handler {
  nodeId: NodeId;
  type: ts.FunctionTypeNode;
  /** The printed type, to compare two uses. */
  text: string;
  /** Uses `SyntheticEvent` from react. */
  native: boolean;
}

/** Event props a native node may get: `onClick`, `onMouseEnter`, … */
const NATIVE_EVENT = /^on[A-Z][A-Za-z]*$/;
/**
 * JSX text that must go in `{'…'}`: braces, angle brackets, outer spaces, and
 * runs of spaces Prettier would fold into one (and see needsStringLiteral).
 */
const NEEDS_STRING = /[{}<>]|^\s|\s$|\s{2}/;
const PROBE_CLASS = 'probe';

const importKey = (importPath: string, exportName: string): string =>
  `${importPath}\u0000${exportName}`;

/** The node's CSS under `className`; with `style`, as if that were its base style. */
function compile(ctx: Context, id: NodeId, className: string, style?: Style): string {
  try {
    const own = lookup(ctx.doc.nodes, id);
    const doc =
      own === undefined || style === undefined
        ? ctx.doc
        : { ...ctx.doc, nodes: { ...ctx.doc.nodes, [id]: { ...own, style } } };
    return compileNodeCss(doc, id, { className });
  } catch (error) {
    if (error instanceof StyleError) {
      throw new CodegenError('STYLE_ERROR', `node ${id}: ${error.message}`, id, error);
    }
    throw error;
  }
}

function getNode(ctx: Context, id: NodeId): CanvasNode {
  const node = lookup(ctx.doc.nodes, id);
  if (node === undefined) {
    const error = new StyleError('NODE_NOT_FOUND', `node ${id} does not exist`);
    throw new CodegenError('STYLE_ERROR', error.message, id, error);
  }
  return node;
}

/**
 * The node's class, claimed in tree order: `meta.name` in camelCase, else
 * `root` for the page root or `<base><n>`. A node whose CSS is empty gets no
 * class and uses up no name.
 */
function classFor(
  ctx: Context,
  node: CanvasNode,
  base: string,
  isRoot = false,
): ClassRef | undefined {
  const known = ctx.classes.get(node.id);
  if (known !== undefined) return known ?? undefined;
  const variant = ctx.variantClasses.get(node.id) ?? variantClassesFor(ctx, node, base, isRoot);
  if (variant !== undefined) return variant;
  if (compile(ctx, node.id, PROBE_CLASS) === '') {
    ctx.classes.set(node.id, null);
    return undefined;
  }
  const name = claimClass(ctx, node, base, isRoot);
  ctx.css.push(compile(ctx, node.id, name));
  ctx.classes.set(node.id, name);
  return name;
}

/** `meta.name` in camelCase, else `root` for a root or `<base><n>`. */
function claimClass(ctx: Context, node: CanvasNode, base: string, isRoot: boolean): string {
  const fromMeta = classNameFromMeta(node.meta?.name);
  return fromMeta !== undefined
    ? ctx.namer.exact(fromMeta)
    : isRoot
      ? ctx.namer.exact('root')
      : ctx.namer.numbered(base);
}

/**
 * The classes of a node with variant styles in the component being
 * generated: for each combination of the options of the axes it has styles
 * on, the node's whole CSS (states and breakpoints too) with that
 * combination's style (base, then each axis's layer in axis order) as its
 * base style, named `<class>_<option>_<option>…` after the class the node
 * would have had. A combination with no CSS gets no class. undefined when
 * the node has no such styles (or is outside a component), and also when no
 * combination has CSS (the node is then recorded as having no class).
 */
function variantClassesFor(
  ctx: Context,
  node: CanvasNode,
  base: string,
  isRoot: boolean,
): VariantClasses | undefined {
  const axes =
    ctx.component === undefined ? [] : styledAxes(node, ctx.component.def.variants ?? []);
  if (axes.length === 0) return undefined;
  let combos: string[][] = [[]];
  for (const axis of axes) {
    combos = combos.flatMap((combo) => axis.options.map((option) => [...combo, option]));
  }
  const styles = combos.map((combo) => {
    const style = variantStyleOf(node, axes, (axis) => combo[axes.indexOf(axis)] as string);
    return compile(ctx, node.id, PROBE_CLASS, style) === '' ? undefined : style;
  });
  if (styles.every((style) => style === undefined)) {
    ctx.classes.set(node.id, null);
    return undefined;
  }
  const prefix = claimClass(ctx, node, base, isRoot);
  const table = new Map<string, string | null>();
  combos.forEach((combo, i) => {
    const style = styles[i];
    if (style === undefined) {
      table.set(comboKey(combo), null);
      return;
    }
    const name = ctx.namer.exact(`${prefix}_${combo.join('_')}`);
    ctx.css.push(compile(ctx, node.id, name, style));
    table.set(comboKey(combo), name);
  });
  const classes: VariantClasses = { axes, table };
  ctx.variantClasses.set(node.id, classes);
  return classes;
}

const comboKey = (combo: readonly string[]): string => combo.join('\u0000');

/**
 * `{ sm: { light: styles.a, … }, … }[props.size ?? 'md'][props.tone ?? 'light']`:
 * the class of the combination the props choose (undefined for one without CSS).
 */
function variantClassExpression({ axes, table }: VariantClasses): ts.Expression {
  const level = (depth: number, combo: string[]): ts.Expression => {
    const axis = axes[depth];
    if (axis === undefined) {
      const name = table.get(comboKey(combo));
      return name === undefined || name === null
        ? f.createIdentifier('undefined')
        : f.createPropertyAccessExpression(f.createIdentifier('styles'), name);
    }
    return f.createObjectLiteralExpression(
      axis.options.map((option) =>
        f.createPropertyAssignment(
          f.createStringLiteral(option),
          level(depth + 1, [...combo, option]),
        ),
      ),
      true,
    );
  };
  return axes.reduce<ts.Expression>(
    (table, axis) => f.createElementAccessExpression(table, orDefault(axis.name, axis.default)),
    level(0, []),
  );
}

const attr = (name: string, value: ts.JsxAttributeValue | undefined): ts.JsxAttribute =>
  f.createJsxAttribute(f.createIdentifier(name), value);

const classAttr = (cls: ClassRef | undefined): ts.JsxAttribute[] =>
  cls === undefined
    ? []
    : [
        attr(
          'className',
          f.createJsxExpression(
            undefined,
            typeof cls === 'string'
              ? f.createPropertyAccessExpression(f.createIdentifier('styles'), cls)
              : variantClassExpression(cls),
          ),
        ),
      ];

/** Every class the file's CSS module declares. */
const classNamesOf = (ctx: Context): string[] => [
  ...[...ctx.classes.values()].filter((cls) => cls !== null),
  ...[...ctx.variantClasses.values()].flatMap(({ table }) =>
    [...table.values()].filter((cls) => cls !== null),
  ),
];

function useBinding(
  ctx: Context,
  node: CanvasNode,
  parts: string[],
  type: BindType,
  fallback?: BindDefault,
  sample?: unknown,
): void {
  if (ctx.component !== undefined) {
    throw unsupported(
      node.id,
      `node ${node.id} in component ${ctx.component.def.name} binds ${parts.join('.')}; bindings in components are not supported yet`,
    );
  }
  const top = parts[0] as string;
  if (ctx.handlers.has(top)) {
    throw new CodegenError(
      'INVALID_BINDING',
      `binding ${parts.join('.')} on node ${node.id} uses the event handler name ${top}`,
      node.id,
    );
  }
  addBinding(ctx.binds, parts, type, node.id, fallback, sample);
}

/**
 * A prop value; a binding is recorded as needing `type`, with the prop's
 * default `fallback` and the binding's example data `sample`.
 */
function resolveProp(
  ctx: Context,
  node: CanvasNode,
  value: unknown,
  type: BindType,
  fallback?: BindDefault,
  sample?: unknown,
): Resolved {
  const resolved = resolve(value, ctx.doc.tokens, (path) => {
    throw new CodegenError(
      'INVALID_BINDING',
      `binding ${JSON.stringify(path)} on node ${node.id} is not a path of JS identifiers`,
      node.id,
    );
  });
  if (resolved.kind === 'bind') useBinding(ctx, node, resolved.parts, type, fallback, sample);
  return resolved;
}

/** The attribute for one prop value, or nothing when the value is left out. */
function propAttr(
  ctx: Context,
  node: CanvasNode,
  name: string,
  value: unknown,
  type: BindType,
  fallback?: BindDefault,
  sample?: unknown,
): ts.JsxAttribute[] {
  const resolved = resolveProp(ctx, node, value, type, fallback, sample);
  if (resolved.kind === 'omit') return [];
  if (resolved.kind === 'bind') {
    return [attr(name, f.createJsxExpression(undefined, propsAccess(resolved.parts)))];
  }
  const jsxValue = fixedAttributeValue(resolved.value);
  return jsxValue === null ? [] : [attr(name, jsxValue)];
}

/** An event the node may have: its handler type, read only when the node uses the event. */
type EventType = { type: () => ts.FunctionTypeNode; native: boolean };

/**
 * `onClick={props.onCreate}` for each event `typeOf` allows, sorted by event
 * name. A handler used again must have the same type, else
 * HANDLER_SIGNATURE_CONFLICT.
 */
function eventAttrs(
  ctx: Context,
  node: CanvasNode,
  typeOf: (event: string) => EventType | undefined,
): ts.JsxAttribute[] {
  const out: ts.JsxAttribute[] = [];
  const events = Object.entries(node.events ?? {}).sort(([a], [b]) => byCodeUnit(a, b));
  for (const [event, handler] of events) {
    const eventKind = typeOf(event);
    if (eventKind === undefined) continue;
    // The handler becomes a prop of the view, so the names a prop may not have are refused too.
    if (!isValidPropName(handler) || ctx.binds.has(handler)) {
      throw new CodegenError(
        'INVALID_BINDING',
        `handler ${JSON.stringify(handler)} of ${event} on node ${node.id} is not a free JS identifier a prop may have`,
        node.id,
      );
    }
    const type = eventKind.type();
    const text = printNode(type);
    const known = ctx.handlers.get(handler);
    if (known === undefined) {
      ctx.handlers.set(handler, { nodeId: node.id, type, text, native: eventKind.native });
    } else if (known.text !== text) {
      throw new CodegenError(
        'HANDLER_SIGNATURE_CONFLICT',
        `handler ${handler} is ${known.text} on node ${known.nodeId} but ${text} on node ${node.id}`,
        node.id,
      );
    }
    out.push(attr(event, f.createJsxExpression(undefined, propsAccess([handler]))));
  }
  return out;
}

const NATIVE_EVENT_TYPE: EventType = { type: nativeEventType, native: true };

const nativeEvents = (ctx: Context, node: CanvasNode): ts.JsxAttribute[] =>
  eventAttrs(ctx, node, (event) => (NATIVE_EVENT.test(event) ? NATIVE_EVENT_TYPE : undefined));

/** The exposed prop of the component being generated that targets `field` of `node`. */
const exposedProp = (
  ctx: Context,
  node: CanvasNode,
  field: PropField,
): ComponentPropDef | undefined =>
  ctx.component?.byNode.get(node.id)?.find((prop) => prop.target.field === field);

/** `props.<name> ?? <value>` */
const orDefault = (name: string, value: unknown): ts.Expression =>
  f.createBinaryExpression(
    propsAccess([name]),
    f.createToken(ts.SyntaxKind.QuestionQuestionToken),
    literal(value),
  );

/** `props.<name> === undefined ? <whenUndefined> : <otherwise>` */
const ifGiven = (
  name: string,
  whenUndefined: ts.Expression,
  otherwise: ts.Expression,
): ts.Expression =>
  f.createConditionalExpression(
    f.createBinaryExpression(
      propsAccess([name]),
      f.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
      f.createIdentifier('undefined'),
    ),
    f.createToken(ts.SyntaxKind.QuestionToken),
    whenUndefined,
    f.createToken(ts.SyntaxKind.ColonToken),
    otherwise,
  );

/**
 * `style={props.bg === undefined ? undefined : { background: props.bg }}` for
 * the exposed style props on `node` (several are spread into one object). x
 * and y only move a child of a free layout, as on the canvas. A border width
 * on a node with no border style also sets `borderStyle: 'solid'`, as
 * @linkly/style does.
 */
function styleAttrs(ctx: Context, node: CanvasNode): ts.JsxAttribute[] {
  const props = (ctx.component?.byNode.get(node.id) ?? []).filter((prop) =>
    prop.target.field.startsWith('style.'),
  );
  if (props.length === 0) return [];
  const parentId = findParent(ctx.doc, node.id);
  const parent = parentId === undefined ? undefined : lookup(ctx.doc.nodes, parentId)?.layout;
  const parts: ts.Expression[] = [];
  for (const prop of props) {
    const key = prop.target.field.slice('style.'.length);
    // Checked by exposedMembers before any node is drafted.
    const style = inlineStyleOf(key);
    if (style === undefined || (style.freeChildOnly === true && parent?.mode !== 'free')) continue;
    const members = [
      f.createPropertyAssignment(style.css, inlineStyleValue(style, propsAccess([prop.name]))),
    ];
    if (key === 'borderWidth' && node.style.borderStyle === undefined) {
      members.push(f.createPropertyAssignment('borderStyle', f.createStringLiteral('solid')));
    }
    const object = f.createObjectLiteralExpression(members, false);
    parts.push(ifGiven(prop.name, f.createIdentifier('undefined'), object));
  }
  if (parts.length === 0) return [];
  const value =
    parts.length === 1
      ? (parts[0] as ts.Expression)
      : f.createObjectLiteralExpression(
          parts.map((part) => f.createSpreadAssignment(f.createParenthesizedExpression(part))),
          false,
        );
  return [attr('style', f.createJsxExpression(undefined, value))];
}

const element = (
  tag: Tag,
  attrs: ts.JsxAttributeLike[],
  children: JsxDraft[],
): JsxElementDraft => ({
  type: 'element',
  tag,
  attrs,
  children,
});
const intrinsic = (name: string): Tag => ({ kind: 'intrinsic', name });
const textChildren = (text: string | undefined): JsxDraft[] =>
  text === undefined || text === '' ? [] : [{ type: 'text', text }];

function childDrafts(ctx: Context, node: CanvasNode): JsxDraft[] {
  return node.children.flatMap((id) => nodeDrafts(ctx, id));
}

/**
 * `src` and `alt` like the renderer: a string, a binding, or '' for anything
 * else. Exposed by the component being generated: `props.<name> ?? <value>`.
 */
function imageAttr(ctx: Context, node: CanvasNode, key: 'src' | 'alt'): ts.JsxAttribute[] {
  const resolved: Resolved = Object.hasOwn(node.props, key)
    ? resolveProp(ctx, node, node.props[key], { kind: 'string' })
    : { kind: 'omit' };
  if (resolved.kind === 'bind') {
    return [attr(key, f.createJsxExpression(undefined, propsAccess(resolved.parts)))];
  }
  const text =
    resolved.kind === 'fixed' && typeof resolved.value === 'string' ? resolved.value : '';
  const prop = exposedProp(ctx, node, `props.${key}`);
  if (prop !== undefined) {
    const value =
      key === 'src' && text === '' ? propsAccess([prop.name]) : orDefault(prop.name, text);
    return [attr(key, f.createJsxExpression(undefined, value))];
  }
  // An empty src is left out, as on the canvas.
  if (key === 'src' && text === '') return [];
  return [attr(key, fixedAttributeValue(text) as ts.JsxAttributeValue)];
}

/**
 * A pack prop the component being generated exposes: `name={props.p ?? v}`
 * with the node's value, else the manifest default; with neither, the prop is
 * passed only when given (exactOptionalPropertyTypes refuses an undefined).
 */
function exposedPackAttr(
  node: CanvasNode,
  name: string,
  propName: string,
  spec: Exclude<PropSpec, { type: 'event' }>,
): ts.JsxAttributeLike {
  const fallback = Object.hasOwn(node.props, name) ? node.props[name] : defaultOf(spec);
  if (fallback !== undefined) {
    return attr(name, f.createJsxExpression(undefined, orDefault(propName, fallback)));
  }
  const given = f.createObjectLiteralExpression(
    [f.createPropertyAssignment(name, propsAccess([propName]))],
    false,
  );
  return f.createJsxSpreadAttribute(
    f.createParenthesizedExpression(
      ifGiven(propName, f.createObjectLiteralExpression([], false), given),
    ),
  );
}

/**
 * What a binding in pack prop `name` needs, and its example data: a data
 * prop's type comes from dataTypeOf (its spec, sample and sibling props).
 * INVALID_SAMPLE for a sample that does not fit, or one on a prop that is not data.
 */
function packPropUse(
  node: CanvasNode,
  name: string,
  spec: Exclude<PropSpec, { type: 'event' }>,
  value: unknown,
): { type: BindType; sample?: unknown } {
  const ref = bindRefOf(value);
  const sample = ref !== undefined && 'sample' in ref ? ref.sample : undefined;
  if (spec.type !== 'data') {
    if (sample !== undefined) {
      throw new CodegenError(
        'INVALID_SAMPLE',
        `node ${node.id} prop ${name}: only a data prop takes example data`,
        node.id,
      );
    }
    return { type: bindTypeOf(spec) };
  }
  if (ref === undefined) return { type: bindTypeOf(spec) };
  const result = dataTypeOf(spec, value, node.props);
  if (!result.ok) {
    throw new CodegenError(
      'INVALID_SAMPLE',
      `node ${node.id} prop ${name}: ${result.message}`,
      node.id,
    );
  }
  return { type: result.type, ...(sample !== undefined && { sample }) };
}

function packDrafts(
  ctx: Context,
  node: CanvasNode,
  ref: Extract<ComponentRef, { source: 'pack' }>,
): JsxDraft[] {
  const entry = ctx.registry.get({ pack: ref.pack, name: ref.name });
  if (entry === undefined) {
    throw new CodegenError(
      'COMPONENT_NOT_FOUND',
      `node ${node.id} uses ${ref.pack}/${ref.name}, which is not registered`,
      node.id,
    );
  }
  const { manifest } = entry;
  const useKey = importKey(entry.pack, manifest.name);
  if (!ctx.packUses.has(useKey)) {
    ctx.packUses.set(useKey, { pack: entry.pack, manifest, nodeId: node.id });
  }
  const exportName = manifest.exportName ?? manifest.name;
  const key = importKey(manifest.importPath, exportName);
  if (!ctx.imports.has(key)) {
    ctx.imports.set(key, { importPath: manifest.importPath, exportName, nodeId: node.id });
  }
  const wrapped = manifest.style.target !== 'className';
  const cls = classFor(ctx, node, camelCase(manifest.name));
  const children = manifest.canHaveChildren ? childDrafts(ctx, node) : [];

  // The node's own class and children win, as on the canvas: any child, even a hidden one.
  const ownChildren = manifest.canHaveChildren && node.children.length > 0;
  const attrs: ts.JsxAttributeLike[] = wrapped ? [] : classAttr(cls);
  for (const [name, spec] of Object.entries(manifest.props)) {
    if (spec.type === 'event') continue;
    if ((name === 'className' && !wrapped) || (name === 'children' && ownChildren)) {
      continue;
    }
    const prop = exposedProp(ctx, node, `props.${name}`);
    if (prop !== undefined) {
      attrs.push(exposedPackAttr(node, name, prop.name, spec));
      continue;
    }
    if (!Object.hasOwn(node.props, name)) continue;
    const value = node.props[name];
    const { type, sample } = packPropUse(node, name, spec, value);
    attrs.push(...propAttr(ctx, node, name, value, type, defaultOf(spec), sample));
  }
  attrs.push(
    ...eventAttrs(ctx, node, (event) => {
      const spec = lookup(manifest.props, event);
      return spec?.type === 'event'
        ? { type: () => eventType(spec.signature, node.id), native: false }
        : undefined;
    }),
  );
  const component = element({ kind: 'component', key }, attrs, children);
  if (!wrapped) return [component];
  return [element(intrinsic('div'), [...classAttr(cls), ...styleAttrs(ctx, node)], [component])];
}

/** Whether the canvas applies an override of `field` with `value` (resolveInstance's rule). */
function overrideFits(field: PropField, value: unknown): boolean {
  if (field === 'text') return typeof value === 'string';
  if (field.startsWith('style.')) {
    return styleSchema.safeParse({ [field.slice('style.'.length)]: value }).success;
  }
  return true;
}

/**
 * A token override of a plain string style (background, color, …) as the
 * canvas draws it: `var(--<token>)`. undefined for any other target, which
 * cannot take a token.
 */
function tokenOverride(
  ctx: Context,
  node: CanvasNode,
  field: PropField,
  token: string,
): string | undefined {
  const style = field.startsWith('style.')
    ? inlineStyleOf(field.slice('style.'.length))
    : undefined;
  if (style?.unit !== 'string' || style.keywords !== undefined) return undefined;
  try {
    if (!Object.hasOwn(ctx.doc.tokens, token)) {
      throw new StyleError('TOKEN_NOT_FOUND', `token ${token} does not exist`);
    }
    return `var(${cssVarName(token)})`;
  } catch (error) {
    if (error instanceof StyleError) {
      throw new CodegenError('STYLE_ERROR', `node ${node.id}: ${error.message}`, node.id, error);
    }
    throw error;
  }
}

/**
 * `title="X"` for each prop the instance overrides, in the component's prop
 * order, then `size="sm"` for each axis it chose an option on, in axis
 * order. An override the canvas ignores (it does not fit its target, or is
 * not an option of its axis) is left out; a token on a plain string style
 * becomes `"var(--…)"`; any other token or a binding is
 * UNSUPPORTED_IN_COMPONENT.
 */
function instanceAttrs(ctx: Context, node: CanvasNode, def: ComponentDef): ts.JsxAttribute[] {
  const attrs: ts.JsxAttribute[] = [];
  for (const { name, target } of def.props) {
    if (!Object.hasOwn(node.props, name)) continue;
    let value = node.props[name];
    // The canvas ignores an override that does not fit its target; so does the code.
    if (!overrideFits(target.field, value)) continue;
    const token = refName(value, 'token');
    const asVar = token === undefined ? undefined : tokenOverride(ctx, node, target.field, token);
    if (asVar !== undefined) value = asVar;
    else if (token !== undefined || refName(value, 'bind') !== undefined) {
      throw unsupported(
        node.id,
        `instance ${node.id} of ${def.name} sets ${name} to a token or binding; only a text-valued style takes a token`,
      );
    }
    const jsxValue =
      typeof value === 'string' && !needsStringLiteral(value)
        ? f.createStringLiteral(value)
        : f.createJsxExpression(undefined, literal(value));
    attrs.push(attr(name, jsxValue));
  }
  for (const axis of def.variants ?? []) {
    const value = Object.hasOwn(node.props, axis.name) ? node.props[axis.name] : undefined;
    // The canvas uses the default for a value that is not an option; so does the code.
    if (isVariantValue(axis, value)) attrs.push(attr(axis.name, f.createStringLiteral(value)));
  }
  return attrs;
}

/**
 * A local instance: `<div className={styles.x}><Name title="X" /></div>`,
 * the div carrying the instance's own style (it is always there, as on the
 * canvas, so the component's root sits in the same box), the component
 * imported from its own file.
 */
function localDrafts(ctx: Context, node: CanvasNode, componentId: string): JsxDraft[] {
  const def = lookup(ctx.doc.components, componentId);
  if (def === undefined) {
    throw new CodegenError(
      'COMPONENT_NOT_FOUND',
      `node ${node.id} uses local component ${componentId}, which does not exist`,
      node.id,
    );
  }
  // parseDocument refuses such a name; it becomes an identifier and a path, so check anyway.
  if (!/^[A-Z][A-Za-z0-9]*$/.test(def.name)) {
    throw unsupported(
      node.id,
      `local component ${def.id} is named ${JSON.stringify(def.name)}, which is not PascalCase`,
    );
  }
  if (!ctx.locals.has(def.id)) ctx.locals.set(def.id, { def, nodeId: node.id });
  const importPath = componentImportPath(def.name);
  const key = importKey(importPath, def.name);
  if (!ctx.imports.has(key)) {
    ctx.imports.set(key, { importPath, exportName: def.name, nodeId: node.id });
  }
  const cls = classFor(ctx, node, camelCase(def.name));
  const component = element({ kind: 'component', key }, instanceAttrs(ctx, node, def), []);
  return [element(intrinsic('div'), [...classAttr(cls), ...styleAttrs(ctx, node)], [component])];
}

/** A text node's children: its text, or `props.<name> ?? <text>` when the component exposes it. */
function textNodeChildren(ctx: Context, node: CanvasNode): JsxDraft[] {
  const prop = exposedProp(ctx, node, 'text');
  if (prop === undefined) return textChildren(node.text);
  return [{ type: 'expr', expr: orDefault(prop.name, node.text ?? '') }];
}

/** The JSX for one node: nothing when hidden, a comment for a code island. */
function nodeDrafts(ctx: Context, id: NodeId): JsxDraft[] {
  const node = getNode(ctx, id);
  if (node.meta?.hidden === true) return [];
  switch (node.kind) {
    case 'frame':
    case 'element': {
      const tag = safeTag(node.tag ?? 'div');
      const cls = classFor(ctx, node, node.kind === 'frame' ? 'frame' : tag);
      const attrs = [...classAttr(cls), ...styleAttrs(ctx, node), ...nativeEvents(ctx, node)];
      return [element(intrinsic(tag), attrs, isVoidTag(tag) ? [] : childDrafts(ctx, node))];
    }
    case 'text': {
      const tag = safeTag(node.tag ?? 'p');
      const cls = classFor(ctx, node, 'text');
      const attrs = [...classAttr(cls), ...styleAttrs(ctx, node), ...nativeEvents(ctx, node)];
      return [element(intrinsic(tag), attrs, isVoidTag(tag) ? [] : textNodeChildren(ctx, node))];
    }
    case 'image': {
      const cls = classFor(ctx, node, 'image');
      const attrs = [
        ...classAttr(cls),
        ...styleAttrs(ctx, node),
        ...imageAttr(ctx, node, 'src'),
        ...imageAttr(ctx, node, 'alt'),
        ...nativeEvents(ctx, node),
      ];
      return [element(intrinsic('img'), attrs, [])];
    }
    case 'code-island':
      return [{ type: 'comment', text: `code-island: ${node.id}` }];
    case 'instance': {
      const ref = node.component;
      if (ref === undefined) {
        throw new CodegenError('COMPONENT_NOT_FOUND', `instance ${node.id} has no component`, id);
      }
      return ref.source === 'pack' ? packDrafts(ctx, node, ref) : localDrafts(ctx, node, ref.id);
    }
    default:
      throw new Error(`unknown node kind ${JSON.stringify((node as { kind: unknown }).kind)}`);
  }
}

/** The page root is always `<main>`; a root that is not a frame, element or text goes inside it. */
function rootDraft(ctx: Context, rootId: NodeId): JsxElementDraft {
  const root = getNode(ctx, rootId);
  const main = intrinsic('main');
  if (root.meta?.hidden === true) return element(main, [], []);
  switch (root.kind) {
    case 'frame':
    case 'element':
    case 'text': {
      const cls = classFor(ctx, root, 'root', true);
      const attrs = [...classAttr(cls), ...nativeEvents(ctx, root)];
      const children = root.kind === 'text' ? textChildren(root.text) : childDrafts(ctx, root);
      return element(main, attrs, children);
    }
    default:
      return element(main, [], nodeDrafts(ctx, rootId));
  }
}

const capitalize = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/**
 * Local names for the imported components. In importPath order, the first
 * import of an export name keeps it; a later one with the same name, or a
 * name JSX would read as an HTML tag (lowercase), becomes `<Name><n>` (n
 * from 2) avoiding every other name in the file. So does a name in
 * `avoided` (the react types the file imports). Throws INVALID_PAGE_NAME
 * when a kept name is the page's View or ViewProps name.
 */
function importNames(
  uses: ImportUse[],
  reserved: readonly string[],
  avoided: readonly string[],
): Map<string, string> {
  const sorted = [...uses].sort(
    (a, b) => byCodeUnit(a.importPath, b.importPath) || byCodeUnit(a.exportName, b.exportName),
  );
  const kept = new Set<ImportUse>();
  const keptNames = new Set<string>();
  for (const use of sorted) {
    if (
      /^[a-z]/.test(use.exportName) ||
      keptNames.has(use.exportName) ||
      avoided.includes(use.exportName)
    ) {
      continue;
    }
    if (reserved.includes(use.exportName)) {
      throw new CodegenError(
        'INVALID_PAGE_NAME',
        `the page component ${use.exportName} has the name of the component node ${use.nodeId} imports`,
        use.nodeId,
      );
    }
    kept.add(use);
    keptNames.add(use.exportName);
  }
  const taken = new Set<string>([...reserved, ...avoided, 'styles', 'props', ...keptNames]);
  const names = new Map<string, string>();
  for (const use of sorted) {
    let name = use.exportName;
    if (!kept.has(use)) {
      const base = capitalize(use.exportName);
      let n = 2;
      while (taken.has(`${base}${n}`)) n++;
      name = `${base}${n}`;
      taken.add(name);
    }
    names.set(importKey(use.importPath, use.exportName), name);
  }
  return names;
}

/** `import styles`, `import type { … } from 'react'` when `reactTypes` is not empty, then components by path. */
function importStatements(
  cssFile: string,
  reactTypes: readonly string[],
  uses: ImportUse[],
  names: Map<string, string>,
): ts.Statement[] {
  const byPath = new Map<string, ImportUse[]>();
  for (const use of uses) byPath.set(use.importPath, [...(byPath.get(use.importPath) ?? []), use]);
  const paths = [...byPath.keys()].sort(byCodeUnit);
  const styles = f.createImportDeclaration(
    undefined,
    f.createImportClause(undefined, f.createIdentifier('styles'), undefined),
    f.createStringLiteral(`./${cssFile}`),
  );
  const react =
    reactTypes.length === 0
      ? []
      : [
          f.createImportDeclaration(
            undefined,
            f.createImportClause(
              ts.SyntaxKind.TypeKeyword,
              undefined,
              f.createNamedImports(
                reactTypes.map((name) =>
                  f.createImportSpecifier(false, undefined, f.createIdentifier(name)),
                ),
              ),
            ),
            f.createStringLiteral('react'),
          ),
        ];
  return [
    styles,
    ...react,
    ...paths.map((path) => {
      const specifiers = (byPath.get(path) ?? [])
        .sort((a, b) => byCodeUnit(a.exportName, b.exportName))
        .map((use) => {
          const local = names.get(importKey(use.importPath, use.exportName)) as string;
          return f.createImportSpecifier(
            false,
            local === use.exportName ? undefined : f.createIdentifier(use.exportName),
            f.createIdentifier(local),
          );
        });
      return f.createImportDeclaration(
        undefined,
        f.createImportClause(undefined, undefined, f.createNamedImports(specifiers)),
        f.createStringLiteral(path),
      );
    }),
  ];
}

/** `declare const styles: { readonly <cls>: string; … }; export default styles;`, keys sorted. */
function stylesDeclaration(classNames: readonly string[]): ts.Statement[] {
  const members = [...classNames]
    .sort(byCodeUnit)
    .map((cls) =>
      f.createPropertySignature(
        [f.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
        cls,
        undefined,
        f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
      ),
    );
  const styles = f.createVariableStatement(
    [f.createModifier(ts.SyntaxKind.DeclareKeyword)],
    f.createVariableDeclarationList(
      [f.createVariableDeclaration('styles', undefined, f.createTypeLiteralNode(members))],
      ts.NodeFlags.Const,
    ),
  );
  return [styles, f.createExportAssignment(undefined, undefined, f.createIdentifier('styles'))];
}

/** Bindings as required props of their types, handlers as optional props, sorted by name. */
function propsInterface(ctx: Context, name: string): ts.InterfaceDeclaration {
  const members = [
    ...[...ctx.binds].map(([bind, tree]) =>
      f.createPropertySignature(undefined, bind, undefined, bindTypeNode(tree)),
    ),
    ...[...ctx.handlers].map(([handler, { type }]) =>
      f.createPropertySignature(
        undefined,
        handler,
        f.createToken(ts.SyntaxKind.QuestionToken),
        type,
      ),
    ),
  ].sort((a, b) => byCodeUnit((a.name as ts.Identifier).text, (b.name as ts.Identifier).text));
  return f.createInterfaceDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    name,
    undefined,
    undefined,
    members,
  );
}

/** The react types the view refers to, sorted. */
function reactTypesOf(ctx: Context): string[] {
  const out: string[] = [];
  if ([...ctx.binds.values()].some(usesNode)) out.push('ReactNode');
  if ([...ctx.handlers.values()].some((handler) => handler.native)) out.push('SyntheticEvent');
  return out;
}

/** `{/* text *\/}`: an empty JSX expression carrying a block comment. */
function jsxComment(text: string): ts.JsxExpression {
  const empty = f.createIdentifier('');
  ts.addSyntheticLeadingComment(
    empty,
    ts.SyntaxKind.MultiLineCommentTrivia,
    ` ${text.replace(/\*\//g, '*\\/')} `,
    false,
  );
  return f.createJsxExpression(undefined, empty);
}

function toTs(
  draft: JsxElementDraft,
  names: Map<string, string>,
): ts.JsxElement | ts.JsxSelfClosingElement;
function toTs(draft: JsxDraft, names: Map<string, string>): ts.JsxChild;
function toTs(draft: JsxDraft, names: Map<string, string>): ts.JsxChild {
  if (draft.type === 'text') {
    return NEEDS_STRING.test(draft.text) || needsStringLiteral(draft.text)
      ? f.createJsxExpression(undefined, f.createStringLiteral(draft.text))
      : f.createJsxText(draft.text);
  }
  if (draft.type === 'comment') return jsxComment(draft.text);
  if (draft.type === 'expr') return f.createJsxExpression(undefined, draft.expr);
  const tag = f.createIdentifier(
    draft.tag.kind === 'intrinsic' ? draft.tag.name : (names.get(draft.tag.key) as string),
  );
  const attributes = f.createJsxAttributes(draft.attrs);
  if (draft.children.length === 0) return f.createJsxSelfClosingElement(tag, undefined, attributes);
  return f.createJsxElement(
    f.createJsxOpeningElement(tag, undefined, attributes),
    draft.children.map((child) => toTs(child, names)),
    f.createJsxClosingElement(tag),
  );
}

const generated = async (path: string, body: string): Promise<GeneratedFile> => ({
  path,
  content: await withHeader(body, commentStyleFor(path)),
  kind: 'generated',
});

/**
 * Throws COMPONENT_NAME_COLLISION when a local component the file renders
 * has a name in `reserved` (what the file itself declares) or the import name
 * of a pack component the same file renders.
 */
function checkLocalNames(ctx: Context, reserved: readonly string[], file: string): void {
  const packNames = new Map<string, PackUse>();
  for (const use of ctx.packUses.values()) {
    packNames.set(use.manifest.exportName ?? use.manifest.name, use);
  }
  for (const { def, nodeId } of ctx.locals.values()) {
    const pack = packNames.get(def.name);
    if (reserved.includes(def.name) || pack !== undefined) {
      const other =
        pack === undefined
          ? `the name ${def.name} that ${file} declares`
          : `the pack component ${pack.pack}/${pack.manifest.name} (node ${pack.nodeId})`;
      throw new CodegenError(
        'COMPONENT_NAME_COLLISION',
        `local component ${def.name} (node ${nodeId}) in ${file} has the same name as ${other}; rename the component`,
        nodeId,
      );
    }
  }
}

/**
 * One page as a view component, its CSS Module and the module's types
 * (`src/pages/<Name>/<Name>.view.tsx`, `<Name>.module.css`,
 * `<Name>.module.css.d.ts`, each under an lc-hash header), then the
 * developer file `<Name>.tsx`, then the files of every local component the
 * page uses, nested ones included (see buildComponents). Expects a document
 * that passes `parseDocument`. The same document and registry always give
 * the same bytes.
 */
export async function generatePage(
  doc: CanvasDocument,
  pageId: string,
  options: GeneratePageOptions,
): Promise<GeneratedPage> {
  const { page, locals } = await buildPage(doc, pageId, options);
  const components = await buildComponents(doc, locals, options);
  return { ...page, files: [...page.files, ...components.files] };
}

/**
 * The page's own four files, the pack components the page uses (for the
 * project files) and the local components its view imports.
 */
export async function buildPage(
  doc: CanvasDocument,
  pageId: string,
  { registry }: GeneratePageOptions,
): Promise<{ page: GeneratedPage; packUses: PackUse[]; locals: LocalUse[] }> {
  const page = lookup(doc.pages, pageId);
  if (page === undefined) throw new CodegenError('PAGE_NOT_FOUND', `page ${pageId} does not exist`);
  const position = Object.keys(doc.pages).sort(byCodeUnit).indexOf(pageId) + 1;
  const name = pageComponentName(page.name, position);
  const viewName = `${name}View`;
  const propsName = `${name}ViewProps`;

  const ctx = newContext(doc, registry);
  const root = rootDraft(ctx, page.root);
  checkLocalNames(ctx, [viewName, propsName], `the page ${name}`);
  const uses = [...ctx.imports.values()];
  const reactTypes = reactTypesOf(ctx);
  const names = importNames(uses, [viewName, propsName], reactTypes);

  const cssFile = `${name}.module.css`;
  const view = f.createFunctionDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    undefined,
    viewName,
    undefined,
    [
      f.createParameterDeclaration(
        undefined,
        undefined,
        'props',
        undefined,
        f.createTypeReferenceNode(propsName),
      ),
    ],
    undefined,
    f.createBlock(
      [f.createReturnStatement(f.createParenthesizedExpression(toTs(root, names)))],
      true,
    ),
  );
  const source = printStatements([
    importStatements(cssFile, reactTypes, uses, names),
    [propsInterface(ctx, propsName)],
    [view],
  ]);
  const dir = `src/pages/${name}`;
  const classNames = classNamesOf(ctx);
  const developer = developerSource(name, ctx.binds, ctx.handlers);
  const generatedPage: GeneratedPage = {
    name,
    files: [
      await generated(`${dir}/${name}.view.tsx`, await formatTsx(source, `${name}.view.tsx`)),
      await generated(`${dir}/${cssFile}`, ctx.css.length === 0 ? '' : `${ctx.css.join('\n\n')}\n`),
      await generated(
        `${dir}/${cssFile}.d.ts`,
        await formatTsx(printStatements([stylesDeclaration(classNames)]), `${cssFile}.d.ts`),
      ),
      {
        path: `${dir}/${name}.tsx`,
        content: await formatTsx(developer, `${name}.tsx`),
        kind: 'developer',
      },
    ],
  };
  return {
    page: generatedPage,
    packUses: [...ctx.packUses.values()],
    locals: [...ctx.locals.values()],
  };
}

/** The TypeScript type of exposed pack prop `name`, from its manifest PropSpec as bindings type it. */
function packPropType(
  spec: Exclude<PropSpec, { type: 'event' }>,
  name: string,
  nodeId: NodeId,
): { type: ts.TypeNode; node: boolean } {
  const roots = new Map<string, BindTree>();
  addBinding(roots, [name], bindTypeOf(spec), nodeId);
  const tree = roots.get(name) as BindTree;
  return { type: bindTypeNode(tree), node: usesNode(tree) };
}

/**
 * The `<Name>Props` member for each exposed prop, sorted by name, each
 * optional, and whether one is a slot (`ReactNode`). Throws
 * UNSUPPORTED_IN_COMPONENT for what a prop cannot carry yet: a token or
 * binding as its value, a size or a key a state or breakpoint also sets (an
 * inline style would win over those rules), a style on a pack component
 * styled through className, an event, and a name isValidPropName refuses
 * (key, ref, Object.prototype members: `props.toString` would read the
 * inherited function), which only a damaged document has.
 */
function exposedMembers(
  ctx: Context,
  def: ComponentDef,
): { members: ts.PropertySignature[]; usesReactNode: boolean } {
  let usesReactNode = false;
  const members = def.props.map(({ name, target }) => {
    const node = getNode(ctx, target.node);
    const fail = (why: string) =>
      unsupported(
        node.id,
        `component ${def.name} prop ${name} (${target.field} of node ${node.id}) ${why}`,
      );
    if (!isValidPropName(name)) throw fail('has a name a component prop may not have');
    let type: ts.TypeNode;
    if (target.field === 'text') {
      type = f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
    } else if (target.field.startsWith('props.')) {
      const key = target.field.slice('props.'.length);
      const value = Object.hasOwn(node.props, key) ? node.props[key] : undefined;
      if (refName(value, 'token') !== undefined || refName(value, 'bind') !== undefined) {
        throw fail('has a token or binding as its value');
      }
      const ref = node.component;
      const entry = ref?.source === 'pack' ? ctx.registry.get(ref) : undefined;
      if (ref?.source === 'pack' && entry === undefined) {
        throw new CodegenError(
          'COMPONENT_NOT_FOUND',
          `node ${node.id} uses ${ref.pack}/${ref.name}, which is not registered`,
          node.id,
        );
      }
      const spec = entry === undefined ? undefined : lookup(entry.manifest.props, key);
      if (spec?.type === 'event') throw fail('is an event');
      if (spec !== undefined) {
        const typed = packPropType(spec, name, node.id);
        usesReactNode ||= typed.node;
        type = typed.type;
      } else if (node.kind === 'image' && (key === 'src' || key === 'alt')) {
        type = f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
      } else {
        type = jsonType(value);
      }
    } else {
      const key = target.field.slice('style.'.length) as keyof CanvasNode['style'];
      const style = inlineStyleOf(key);
      if (style === undefined) throw fail('is a size, which depends on the parent layout');
      const value = node.style[key];
      if (refName(value, 'token') !== undefined || refName(value, 'bind') !== undefined) {
        throw fail('has a token or binding as its value');
      }
      const layers = [...Object.values(node.states ?? {}), ...Object.values(node.responsive ?? {})];
      if (layers.some((layer) => layer[key] !== undefined)) {
        throw fail('is also set by a state or breakpoint');
      }
      const variantLayers = Object.values(node.variantStyles ?? {}).flatMap(Object.values<Style>);
      if (variantLayers.some((layer) => layer[key] !== undefined)) {
        throw fail('is also set by a variant');
      }
      const ref = node.component;
      if (ref?.source === 'pack' && ctx.registry.get(ref)?.manifest.style.target === 'className') {
        throw fail('is on a pack component styled through className');
      }
      type = inlineStyleType(style);
    }
    return f.createPropertySignature(
      undefined,
      name,
      f.createToken(ts.SyntaxKind.QuestionToken),
      type,
    );
  });
  members.push(...(def.variants ?? []).map((axis) => variantMember(def, axis)));
  members.sort((a, b) =>
    byCodeUnit((a.name as ts.Identifier).text, (b.name as ts.Identifier).text),
  );
  return { members, usesReactNode };
}

/**
 * `/** 기본값: 'md' *\/ size?: 'sm' | 'md';` for one variant axis. A name
 * isValidPropName refuses is UNSUPPORTED_IN_COMPONENT (only a damaged
 * document has one).
 */
function variantMember(def: ComponentDef, axis: VariantDef): ts.PropertySignature {
  if (!isValidPropName(axis.name)) {
    throw unsupported(
      def.root,
      `component ${def.name} variant axis ${JSON.stringify(axis.name)} has a name a component prop may not have`,
    );
  }
  const member = f.createPropertySignature(
    undefined,
    axis.name,
    f.createToken(ts.SyntaxKind.QuestionToken),
    f.createUnionTypeNode(
      axis.options.map((option) => f.createLiteralTypeNode(f.createStringLiteral(option, true))),
    ),
  );
  const fallback = axis.default.replace(/\*\//g, '*\\/');
  ts.addSyntheticLeadingComment(
    member,
    ts.SyntaxKind.MultiLineCommentTrivia,
    `* 기본값: '${fallback}' `,
    true,
  );
  return member;
}

/** A local component's own three files, what they use, and the local components it renders. */
interface BuiltComponent {
  files: GeneratedFile[];
  packUses: PackUse[];
  locals: LocalUse[];
}

/**
 * `src/components/<Name>/<Name>.tsx` (`export interface <Name>Props` with an
 * optional prop per exposed prop, `export function <Name>(props)` rendering
 * the tree with `props.x ?? <the component's value>`), `<Name>.module.css`
 * and its `.d.ts`, all generated. A bind or event in the tree is
 * UNSUPPORTED_IN_COMPONENT for now.
 */
async function buildComponent(
  doc: CanvasDocument,
  def: ComponentDef,
  registry: Pick<Registry, 'get'>,
): Promise<BuiltComponent> {
  const byNode = new Map<NodeId, ComponentPropDef[]>();
  for (const prop of def.props) {
    byNode.set(prop.target.node, [...(byNode.get(prop.target.node) ?? []), prop]);
  }
  const ctx = newContext(doc, registry, { def, byNode });
  for (const node of collectSubtree(doc, def.root)) {
    const event = Object.keys(node.events ?? {})[0];
    if (event !== undefined) {
      throw unsupported(
        node.id,
        `node ${node.id} in component ${def.name} handles ${event}; events in components are not supported yet`,
      );
    }
  }
  const { members, usesReactNode } = exposedMembers(ctx, def);
  const name = def.name;
  const propsName = `${name}Props`;
  // The root's class is `root`, as a page root's is.
  const root = getNode(ctx, def.root);
  if (
    root.kind === 'frame' ||
    root.kind === 'element' ||
    root.kind === 'text' ||
    root.kind === 'image'
  ) {
    classFor(ctx, root, 'root', true);
  }
  const [draft] = nodeDrafts(ctx, def.root);
  const self = ctx.locals.get(def.id);
  if (self !== undefined) {
    throw new CodegenError(
      'COMPONENT_CYCLE',
      `node ${self.nodeId} puts local component ${def.id} inside itself`,
      self.nodeId,
    );
  }
  checkLocalNames(ctx, [name, propsName], `the component ${name}`);
  for (const pack of ctx.packUses.values()) {
    const imported = pack.manifest.exportName ?? pack.manifest.name;
    if (imported === name || imported === propsName) {
      throw new CodegenError(
        'COMPONENT_NAME_COLLISION',
        `local component ${name} declares ${imported}, the import name of the pack component ${pack.pack}/${pack.manifest.name} (node ${pack.nodeId}) inside it; rename the component`,
        pack.nodeId,
      );
    }
  }
  const uses = [...ctx.imports.values()];
  const reactTypes = usesReactNode ? ['ReactNode'] : [];
  const names = importNames(uses, [name, propsName], reactTypes);
  const body =
    draft?.type === 'element'
      ? f.createParenthesizedExpression(toTs(draft, names))
      : f.createNull();
  const component = f.createFunctionDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    undefined,
    name,
    undefined,
    [
      f.createParameterDeclaration(
        undefined,
        undefined,
        'props',
        undefined,
        f.createTypeReferenceNode(propsName),
      ),
    ],
    undefined,
    f.createBlock([f.createReturnStatement(body)], true),
  );
  const props = f.createInterfaceDeclaration(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    propsName,
    undefined,
    undefined,
    members,
  );
  const cssFile = `${name}.module.css`;
  const source = printStatements([
    importStatements(cssFile, reactTypes, uses, names),
    [props],
    [component],
  ]);
  const dir = `src/components/${name}`;
  const classNames = classNamesOf(ctx);
  return {
    files: [
      await generated(`${dir}/${name}.tsx`, await formatTsx(source, `${name}.tsx`)),
      await generated(`${dir}/${cssFile}`, ctx.css.length === 0 ? '' : `${ctx.css.join('\n\n')}\n`),
      await generated(
        `${dir}/${cssFile}.d.ts`,
        await formatTsx(printStatements([stylesDeclaration(classNames)]), `${cssFile}.d.ts`),
      ),
    ],
    packUses: [...ctx.packUses.values()],
    locals: [...ctx.locals.values()],
  };
}

/**
 * The files of each local component in `uses` and of every local component
 * those render, each component once, in component-name order, with the pack
 * components they use. Throws COMPONENT_CYCLE when a component ends up inside
 * itself, and COMPONENT_NAME_COLLISION when one has the name of a page or two
 * differ only in case.
 */
export async function buildComponents(
  doc: CanvasDocument,
  uses: readonly LocalUse[],
  { registry }: GeneratePageOptions,
): Promise<{ files: GeneratedFile[]; packUses: PackUse[] }> {
  const pageNames = new Map(
    Object.keys(doc.pages)
      .sort(byCodeUnit)
      .map((pageId, index) => [
        pageComponentName((doc.pages[pageId] as { name: string }).name, index + 1),
        pageId,
      ]),
  );
  const built = new Map<string, BuiltComponent>();
  /** Lowercased name → the name of the component that has it. */
  const byFolded = new Map<string, string>();
  const visit = async (use: LocalUse, path: readonly string[]): Promise<void> => {
    const { def, nodeId } = use;
    if (path.includes(def.id)) {
      throw new CodegenError(
        'COMPONENT_CYCLE',
        `node ${nodeId} puts local component ${def.id} inside itself (${[...path, def.id].join(' → ')})`,
        nodeId,
      );
    }
    if (built.has(def.id)) return;
    const page = pageNames.get(def.name);
    if (page !== undefined) {
      throw new CodegenError(
        'COMPONENT_NAME_COLLISION',
        `local component ${def.name} (node ${nodeId}) has the name of page ${page}'s component; rename one`,
        nodeId,
      );
    }
    // macOS and Windows file systems would put both in one src/components/<Name>/ folder.
    const folded = byFolded.get(def.name.toLowerCase());
    if (folded !== undefined) {
      throw new CodegenError(
        'COMPONENT_NAME_COLLISION',
        `local components ${folded} and ${def.name} (node ${nodeId}) differ only in case; rename one`,
        nodeId,
      );
    }
    byFolded.set(def.name.toLowerCase(), def.name);
    const component = await buildComponent(doc, def, registry);
    built.set(def.id, component);
    for (const inner of component.locals) await visit(inner, [...path, def.id]);
  };
  for (const use of uses) await visit(use, []);
  const sorted = [...built.entries()].sort(([a], [b]) =>
    byCodeUnit((doc.components[a] as ComponentDef).name, (doc.components[b] as ComponentDef).name),
  );
  return {
    files: sorted.flatMap(([, component]) => component.files),
    packUses: sorted.flatMap(([, component]) => component.packUses),
  };
}
