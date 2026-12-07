import {
  isValidHandlerName,
  type CanvasDocument,
  type CanvasNode,
  type ComponentRef,
  type NodeId,
} from '@linkly/ir';
import type { ComponentManifest, Registry } from '@linkly/registry';
import { compileNodeCss, StyleError } from '@linkly/style';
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
import { commentStyleFor, withHeader } from './header';
import {
  byCodeUnit,
  camelCase,
  classNameFromMeta,
  createClassNamer,
  pageComponentName,
} from './names';
import { formatTsx, printNode, printStatements } from './print';
import { eventType, nativeEventType } from './signature';
import { isVoidTag, safeTag } from './tags';
import {
  fixedAttributeValue,
  lookup,
  needsStringLiteral,
  propsAccess,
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
   */
  kind: 'generated' | 'developer' | 'merged';
}

export interface GeneratedPage {
  /** The page's component name, e.g. `Login` (the view is `LoginView`). */
  name: string;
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
  attrs: ts.JsxAttribute[];
  children: JsxDraft[];
}
type JsxDraft =
  JsxElementDraft | { type: 'text'; text: string } | { type: 'comment'; text: string };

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
  css: string[];
  imports: Map<string, ImportUse>;
  /** Pack components used, keyed by pack and name, in first-use order. */
  packUses: Map<string, PackUse>;
  /** Binding paths by top-level name, with the types each use needs. */
  binds: Map<string, BindTree>;
  /** Handler names → the node that first used them and their type. */
  handlers: Map<string, Handler>;
}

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

function compile(ctx: Context, id: NodeId, className: string): string {
  try {
    return compileNodeCss(ctx.doc, id, { className });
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
): string | undefined {
  const known = ctx.classes.get(node.id);
  if (known !== undefined) return known ?? undefined;
  if (compile(ctx, node.id, PROBE_CLASS) === '') {
    ctx.classes.set(node.id, null);
    return undefined;
  }
  const fromMeta = classNameFromMeta(node.meta?.name);
  const name =
    fromMeta !== undefined
      ? ctx.namer.exact(fromMeta)
      : isRoot
        ? ctx.namer.exact('root')
        : ctx.namer.numbered(base);
  ctx.css.push(compile(ctx, node.id, name));
  ctx.classes.set(node.id, name);
  return name;
}

const attr = (name: string, value: ts.JsxAttributeValue | undefined): ts.JsxAttribute =>
  f.createJsxAttribute(f.createIdentifier(name), value);

const classAttr = (cls: string | undefined): ts.JsxAttribute[] =>
  cls === undefined
    ? []
    : [
        attr(
          'className',
          f.createJsxExpression(
            undefined,
            f.createPropertyAccessExpression(f.createIdentifier('styles'), cls),
          ),
        ),
      ];

function useBinding(
  ctx: Context,
  node: CanvasNode,
  parts: string[],
  type: BindType,
  fallback?: BindDefault,
): void {
  const top = parts[0] as string;
  if (ctx.handlers.has(top)) {
    throw new CodegenError(
      'INVALID_BINDING',
      `binding ${parts.join('.')} on node ${node.id} uses the event handler name ${top}`,
      node.id,
    );
  }
  addBinding(ctx.binds, parts, type, node.id, fallback);
}

/** A prop value; a binding is recorded as needing `type`, with the prop's default `fallback`. */
function resolveProp(
  ctx: Context,
  node: CanvasNode,
  value: unknown,
  type: BindType,
  fallback?: BindDefault,
): Resolved {
  const resolved = resolve(value, ctx.doc.tokens, (path) => {
    throw new CodegenError(
      'INVALID_BINDING',
      `binding ${JSON.stringify(path)} on node ${node.id} is not a path of JS identifiers`,
      node.id,
    );
  });
  if (resolved.kind === 'bind') useBinding(ctx, node, resolved.parts, type, fallback);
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
): ts.JsxAttribute[] {
  const resolved = resolveProp(ctx, node, value, type, fallback);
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
    if (!isValidHandlerName(handler) || ctx.binds.has(handler)) {
      throw new CodegenError(
        'INVALID_BINDING',
        `handler ${JSON.stringify(handler)} of ${event} on node ${node.id} is not a free JS identifier`,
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

const element = (tag: Tag, attrs: ts.JsxAttribute[], children: JsxDraft[]): JsxElementDraft => ({
  type: 'element',
  tag,
  attrs,
  children,
});
const intrinsic = (name: string): Tag => ({ kind: 'intrinsic', name });
const textChildren = (text: string | undefined): JsxDraft[] =>
  text === undefined || text === '' ? [] : [{ type: 'text', text }];

function childDrafts(ctx: Context, node: CanvasNode, stack: readonly string[]): JsxDraft[] {
  return node.children.flatMap((id) => nodeDrafts(ctx, id, stack));
}

/** `src` and `alt` like the renderer: a string, a binding, or '' for anything else. */
function imageAttr(ctx: Context, node: CanvasNode, key: 'src' | 'alt'): ts.JsxAttribute[] {
  const resolved: Resolved = Object.hasOwn(node.props, key)
    ? resolveProp(ctx, node, node.props[key], { kind: 'string' })
    : { kind: 'omit' };
  if (resolved.kind === 'bind') {
    return [attr(key, f.createJsxExpression(undefined, propsAccess(resolved.parts)))];
  }
  const text =
    resolved.kind === 'fixed' && typeof resolved.value === 'string' ? resolved.value : '';
  // An empty src is left out, as on the canvas.
  if (key === 'src' && text === '') return [];
  return [attr(key, fixedAttributeValue(text) as ts.JsxAttributeValue)];
}

function packDrafts(
  ctx: Context,
  node: CanvasNode,
  ref: Extract<ComponentRef, { source: 'pack' }>,
  stack: readonly string[],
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
  const children = manifest.canHaveChildren ? childDrafts(ctx, node, stack) : [];

  // The node's own class and children win, as on the canvas: any child, even a hidden one.
  const ownChildren = manifest.canHaveChildren && node.children.length > 0;
  const attrs = wrapped ? [] : classAttr(cls);
  for (const [name, spec] of Object.entries(manifest.props)) {
    if (spec.type === 'event' || !Object.hasOwn(node.props, name)) continue;
    if ((name === 'className' && !wrapped) || (name === 'children' && ownChildren)) {
      continue;
    }
    attrs.push(...propAttr(ctx, node, name, node.props[name], bindTypeOf(spec), defaultOf(spec)));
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
  return [wrapped ? element(intrinsic('div'), classAttr(cls), [component]) : component];
}

/** A local instance: its component's tree in place, inside a div carrying the instance's style. */
function localDrafts(
  ctx: Context,
  node: CanvasNode,
  componentId: string,
  stack: readonly string[],
): JsxDraft[] {
  if (stack.includes(componentId)) {
    throw new CodegenError(
      'COMPONENT_CYCLE',
      `node ${node.id} puts local component ${componentId} inside itself`,
      node.id,
    );
  }
  const def = lookup(ctx.doc.components, componentId);
  if (def === undefined) {
    throw new CodegenError(
      'COMPONENT_NOT_FOUND',
      `node ${node.id} uses local component ${componentId}, which does not exist`,
      node.id,
    );
  }
  const cls = classFor(ctx, node, camelCase(def.name));
  const inner = nodeDrafts(ctx, def.root, [...stack, componentId]);
  return [
    element(intrinsic('div'), classAttr(cls), [
      { type: 'comment', text: `component: ${def.name}` },
      ...inner,
    ]),
  ];
}

/** The JSX for one node: nothing when hidden, a comment for a code island. */
function nodeDrafts(ctx: Context, id: NodeId, stack: readonly string[]): JsxDraft[] {
  const node = getNode(ctx, id);
  if (node.meta?.hidden === true) return [];
  switch (node.kind) {
    case 'frame':
    case 'element': {
      const tag = safeTag(node.tag ?? 'div');
      const cls = classFor(ctx, node, node.kind === 'frame' ? 'frame' : tag);
      const attrs = [...classAttr(cls), ...nativeEvents(ctx, node)];
      return [element(intrinsic(tag), attrs, isVoidTag(tag) ? [] : childDrafts(ctx, node, stack))];
    }
    case 'text': {
      const tag = safeTag(node.tag ?? 'p');
      const cls = classFor(ctx, node, 'text');
      const attrs = [...classAttr(cls), ...nativeEvents(ctx, node)];
      return [element(intrinsic(tag), attrs, isVoidTag(tag) ? [] : textChildren(node.text))];
    }
    case 'image': {
      const cls = classFor(ctx, node, 'image');
      const attrs = [
        ...classAttr(cls),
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
      return ref.source === 'pack'
        ? packDrafts(ctx, node, ref, stack)
        : localDrafts(ctx, node, ref.id, stack);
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
      const children = root.kind === 'text' ? textChildren(root.text) : childDrafts(ctx, root, []);
      return element(main, attrs, children);
    }
    default:
      return element(main, [], nodeDrafts(ctx, rootId, []));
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

/**
 * One page as a view component, its CSS Module and the module's types
 * (`src/pages/<Name>/<Name>.view.tsx`, `<Name>.module.css`,
 * `<Name>.module.css.d.ts`, each under an lc-hash header), then the
 * developer file `<Name>.tsx`. Expects a document that passes
 * `parseDocument`. The same document and registry always give the same bytes.
 */
export async function generatePage(
  doc: CanvasDocument,
  pageId: string,
  options: GeneratePageOptions,
): Promise<GeneratedPage> {
  return (await buildPage(doc, pageId, options)).page;
}

/** generatePage plus the pack components the page uses (for the project files). */
export async function buildPage(
  doc: CanvasDocument,
  pageId: string,
  { registry }: GeneratePageOptions,
): Promise<{ page: GeneratedPage; packUses: PackUse[] }> {
  const page = lookup(doc.pages, pageId);
  if (page === undefined) throw new CodegenError('PAGE_NOT_FOUND', `page ${pageId} does not exist`);
  const position = Object.keys(doc.pages).sort(byCodeUnit).indexOf(pageId) + 1;
  const name = pageComponentName(page.name, position);
  const viewName = `${name}View`;
  const propsName = `${name}ViewProps`;

  const ctx: Context = {
    doc,
    registry,
    namer: createClassNamer(),
    classes: new Map(),
    css: [],
    imports: new Map(),
    packUses: new Map(),
    binds: new Map(),
    handlers: new Map(),
  };
  const root = rootDraft(ctx, page.root);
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
  const classNames = [...ctx.classes.values()].filter((cls) => cls !== null);
  const developer = developerSource(name, ctx.binds, ctx.handlers);
  const generated = async (path: string, body: string): Promise<GeneratedFile> => ({
    path,
    content: await withHeader(body, commentStyleFor(path)),
    kind: 'generated',
  });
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
  return { page: generatedPage, packUses: [...ctx.packUses.values()] };
}
