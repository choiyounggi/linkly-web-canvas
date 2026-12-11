import {
  findParent,
  layoutAt,
  type Breakpoint,
  type CanvasDocument,
  type CanvasNode,
  type InteractionState,
  type Layout,
  type NodeId,
  type ResponsiveBreakpoint,
  type Size,
  type Style,
} from '@linkly/ir';
import { StyleError } from './errors';
import { checkTokenNames, finite, safeText, valueToCss } from './values';

/** Desktop-first: each breakpoint applies at this width and below. */
export const BREAKPOINTS = { tablet: 1023, mobile: 767 } as const satisfies Record<
  ResponsiveBreakpoint,
  number
>;

/** Output order: position → box → layout → border → background/colour → text → other. */
const PROPERTY_ORDER = [
  'position',
  'left',
  'top',
  'z-index',
  'flex',
  'align-self',
  'width',
  'min-width',
  'max-width',
  'height',
  'min-height',
  'max-height',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'display',
  'flex-direction',
  'gap',
  'align-items',
  'justify-content',
  'flex-wrap',
  'grid-template-columns',
  'row-gap',
  'column-gap',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'background',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-align',
  'opacity',
  'box-shadow',
  'overflow',
] as const;
type Property = (typeof PROPERTY_ORDER)[number];
type Decls = Map<Property, string>;

/** Values that undo a declaration a lower layer made and this layer no longer makes. */
const RESET: Partial<Record<Property, string>> = {
  position: 'static',
  left: 'auto',
  top: 'auto',
  display: 'block',
  flex: '0 1 auto',
  'align-self': 'auto',
  width: 'auto',
  height: 'auto',
  'min-width': 'auto',
  'min-height': 'auto',
};

/** Cascade order among states: a later state wins over an earlier one. */
const STATE_ORDER: readonly InteractionState[] = ['hover', 'focus', 'active', 'disabled'];
const CLASS_NAME = /^-?[_a-zA-Z][_a-zA-Z0-9-]*$/;
const PERCENT = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?%$/;
const ALIGN = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch' };
const JUSTIFY = {
  start: 'flex-start',
  end: 'flex-end',
  center: 'center',
  'space-between': 'space-between',
};

/** Where a parent's layouts come from: its base layout and its breakpoint layouts. */
type LayoutSource = Pick<CanvasNode, 'layout' | 'responsiveLayout'>;

/** A node at one breakpoint. */
interface Context {
  doc: CanvasDocument;
  node: CanvasNode;
  /** The node's own layout at this breakpoint. */
  layout: Layout;
  /** Layout of the parent at this breakpoint; undefined for a page or component root. */
  parent: Layout | undefined;
}

const contextAt = (
  doc: CanvasDocument,
  node: CanvasNode,
  parent: LayoutSource | undefined,
  bp: Breakpoint,
): Context => ({
  doc,
  node,
  layout: layoutAt(node, bp),
  parent: parent === undefined ? undefined : layoutAt(parent, bp),
});

/** A number → px, a percentage as is, fill → 100%, hug → fit-content. */
function plainSize(size: Size, where: string): string {
  if (typeof size === 'number') return `${finite(size, where)}px`;
  if (size === 'fill') return '100%';
  if (size === 'hug') return 'fit-content';
  if (typeof size === 'string' && PERCENT.test(size)) return size;
  throw new StyleError('INVALID_VALUE', `${where}: ${JSON.stringify(size)} is not a size`);
}

/** width/height: fill and hug depend on the parent's layout (see the T1.2 table). */
function setAxisSize(out: Decls, axis: 'width' | 'height', size: Size, ctx: Context): void {
  const where = `${ctx.node.id}.${axis}`;
  const parent = ctx.parent;
  if ((size === 'fill' || size === 'hug') && parent?.mode === 'stack') {
    const main = (parent.direction === 'row') === (axis === 'width');
    if (main && size === 'fill') {
      out.set('flex', '1 1 0');
      out.set(axis === 'width' ? 'min-width' : 'min-height', '0');
    } else if (main) {
      out.set('flex', '0 0 auto');
    } else {
      out.set('align-self', size === 'fill' ? 'stretch' : 'flex-start');
    }
    return;
  }
  out.set(axis, plainSize(size, where));
}

function setLayout(out: Decls, ctx: Context): void {
  const { doc, node, layout } = ctx;
  const where = (key: string) => `${node.id}.layout.${key}`;
  if (layout.mode === 'stack') {
    out.set('display', 'flex');
    out.set('flex-direction', safeText(layout.direction, where('direction')));
    out.set('flex-wrap', layout.wrap ? 'wrap' : 'nowrap');
    out.set('align-items', mapped(ALIGN, layout.align, where('align')));
    out.set('justify-content', mapped(JUSTIFY, layout.justify, where('justify')));
    out.set('gap', valueToCss(doc, layout.gap, where('gap')));
  } else if (layout.mode === 'grid') {
    out.set('display', 'grid');
    out.set('grid-template-columns', safeText(layout.columns, where('columns')));
    out.set('row-gap', valueToCss(doc, layout.rowGap, where('rowGap')));
    out.set('column-gap', valueToCss(doc, layout.columnGap, where('columnGap')));
  }
}

function mapped(table: Record<string, string>, key: string, where: string): string {
  if (!Object.hasOwn(table, key)) {
    throw new StyleError('INVALID_VALUE', `${where}: ${JSON.stringify(key)} is not allowed`);
  }
  return table[key] as string;
}

/** Every declaration one style produces for this node in its parent's layout. */
function declarations(style: Style, ctx: Context): Decls {
  const { doc, node } = ctx;
  const out: Decls = new Map();
  const where = (key: string) => `${node.id}.${key}`;
  const set = (prop: Property, key: keyof Style, unitless = false) => {
    const value = style[key];
    if (value !== undefined) out.set(prop, valueToCss(doc, value, where(key), unitless));
  };

  // Position. A free child is absolute even when it is a free container itself.
  if (ctx.parent?.mode === 'free') {
    out.set('position', 'absolute');
    out.set('left', `${finite(style.x ?? 0, where('x'))}px`);
    out.set('top', `${finite(style.y ?? 0, where('y'))}px`);
  } else if (ctx.layout.mode === 'free') {
    out.set('position', 'relative');
  }
  set('z-index', 'zIndex', true);

  // Box. Explicit min/max sizes are set after width/height so they win over
  // the min-width: 0 that a fill in a row adds.
  if (style.width !== undefined) setAxisSize(out, 'width', style.width, ctx);
  if (style.height !== undefined) setAxisSize(out, 'height', style.height, ctx);
  const sizes = [
    ['min-width', 'minWidth'],
    ['max-width', 'maxWidth'],
    ['min-height', 'minHeight'],
    ['max-height', 'maxHeight'],
  ] as const;
  for (const [prop, key] of sizes) {
    const size = style[key];
    if (size !== undefined) out.set(prop, plainSize(size, where(key)));
  }
  set('padding-top', 'paddingTop');
  set('padding-right', 'paddingRight');
  set('padding-bottom', 'paddingBottom');
  set('padding-left', 'paddingLeft');

  setLayout(out, ctx);

  set('border-width', 'borderWidth');
  set('border-style', 'borderStyle');
  if (style.borderWidth !== undefined && style.borderStyle === undefined) {
    out.set('border-style', 'solid');
  }
  set('border-color', 'borderColor');
  set('border-radius', 'borderRadius');

  set('background', 'background');
  set('color', 'color');

  set('font-family', 'fontFamily');
  set('font-size', 'fontSize');
  set('font-weight', 'fontWeight', true);
  set('line-height', 'lineHeight', true);
  set('letter-spacing', 'letterSpacing');
  set('text-align', 'textAlign');

  set('opacity', 'opacity', true);
  set('box-shadow', 'shadow');
  set('overflow', 'overflow');
  return out;
}

/**
 * Declarations for a layer (state or breakpoint) drawn over `lower`: what the
 * layer's own keys produce, plus resets for anything `lower` derived that the
 * merged style no longer does (e.g. base width: fill in a row sets flex, so a
 * tablet width: 200 must reset flex or the fixed width is ignored).
 * `lower` is drawn in `lowerCtx` and the layer in `ctx`: at a breakpoint where
 * the node's or its parent's layout changes, the two differ.
 */
function layerDeclarations(
  lower: Style,
  layer: Style,
  ctx: Context,
  lowerCtx: Context = ctx,
): Decls {
  const below = declarations(lower, lowerCtx);
  const merged = declarations({ ...lower, ...layer }, ctx);
  const own = declarations(layer, ctx);
  const context = declarations({}, ctx);
  const out: Decls = new Map();
  for (const [prop, value] of merged) {
    if (below.get(prop) !== value || own.get(prop) !== context.get(prop)) out.set(prop, value);
  }
  // row-gap and column-gap are printed after gap: reset to initial they would
  // undo the gap this layer sets, so they take its value instead.
  const gap = merged.get('gap');
  for (const prop of below.keys()) {
    if (merged.has(prop)) continue;
    const longhand = prop === 'row-gap' || prop === 'column-gap';
    out.set(prop, longhand && gap !== undefined ? gap : (RESET[prop] ?? 'initial'));
  }
  return out;
}

function rule(selector: string, decls: Decls, indent = ''): string {
  if (decls.size === 0) return '';
  const lines = PROPERTY_ORDER.filter((prop) => decls.has(prop)).map(
    (prop) => `${indent}  ${prop}: ${decls.get(prop) as string};`,
  );
  return `${indent}${selector} {\n${lines.join('\n')}\n${indent}}`;
}

function checkClassName(className: string): string {
  if (!CLASS_NAME.test(className)) {
    throw new StyleError(
      'INVALID_CLASS_NAME',
      `${JSON.stringify(className)} is not a valid CSS class name`,
    );
  }
  return className;
}

function pseudoSelector(state: InteractionState, cls: string): string {
  switch (state) {
    case 'hover':
      return `.${cls}:hover`;
    case 'active':
      return `.${cls}:active`;
    case 'focus':
      return `.${cls}:focus-visible`;
    case 'disabled':
      return `.${cls}:disabled, .${cls}[aria-disabled="true"]`;
  }
}

/**
 * The selector of a state rule. With `force`, an element carrying
 * `data-lc-force="<state>"` matches too, so the canvas can show a state the
 * pointer cannot trigger there.
 */
const stateSelector = (state: InteractionState, cls: string, force: boolean): string =>
  force
    ? `${pseudoSelector(state, cls)}, .${cls}[data-lc-force="${state}"]`
    : pseudoSelector(state, cls);

/**
 * The node's rules. A breakpoint gets an @media rule when the node has a style
 * layer there or its own or its parent's layout changes there; each layer is
 * drawn over the one below in that layer's layouts.
 */
function nodeCss(
  doc: CanvasDocument,
  node: CanvasNode,
  parent: LayoutSource | undefined,
  className: string,
  force = false,
): string {
  const cls = checkClassName(className);
  const ctx = contextAt(doc, node, parent, 'desktop');
  const baseDecls = declarations(node.style, ctx);
  const blocks = [rule(`.${cls}`, baseDecls)];
  /** Each state: its layer, its base rule's declarations, and what that rule left out as base-equal. */
  const states: [InteractionState, Style, Decls, Set<Property>][] = [];
  // Properties a state rule before this one sets.
  const setBefore = new Set<Property>();
  for (const state of STATE_ORDER) {
    const layer = node.states?.[state];
    if (layer === undefined) continue;
    const decls = layerDeclarations(node.style, layer, ctx);
    const dropped = new Set<Property>();
    // A value the base rule already gives changes nothing, unless an earlier
    // state rule set the property: then it must win back over that rule.
    for (const [prop, value] of decls) {
      if (baseDecls.get(prop) === value && !setBefore.has(prop)) {
        decls.delete(prop);
        dropped.add(prop);
      }
    }
    for (const prop of decls.keys()) setBefore.add(prop);
    states.push([state, layer, decls, dropped]);
    blocks.push(rule(stateSelector(state, cls, force), decls));
  }
  // Properties a state rule inside an earlier @media rule set. A later state
  // rule must restate them: they would otherwise win over its base state rule.
  const restated = new Set<Property>();
  // For each state, the properties its rules inside earlier @media rules set.
  const setInMedia = states.map(() => new Set<Property>());
  let lower = node.style;
  let lowerCtx = ctx;
  for (const bp of ['tablet', 'mobile'] as const) {
    const layer = node.responsive?.[bp];
    const bpCtx = contextAt(doc, node, parent, bp);
    // layoutAt hands back the node's own objects, so identity tells a change.
    const relaid = bpCtx.layout !== lowerCtx.layout || bpCtx.parent !== lowerCtx.parent;
    if (layer === undefined && !relaid) continue;
    const rules = [rule(`.${cls}`, layerDeclarations(lower, layer ?? {}, bpCtx, lowerCtx), '  ')];
    if (layer !== undefined) lower = { ...lower, ...layer };
    lowerCtx = bpCtx;
    const lowerDecls = declarations(lower, bpCtx);
    // Where the layouts differ from desktop, a base state rule may hold
    // declarations only the desktop layouts make (a fill's flex in a row);
    // they must be undone inside this breakpoint.
    const desktopLayouts = bpCtx.layout === ctx.layout && bpCtx.parent === ctx.parent;
    // The base state rules were computed over the desktop style; redo each state
    // over the style up to this breakpoint and keep what differs. A property the
    // base state rule left out (base-equal) is needed only where this
    // breakpoint's base value moved away from the desktop one.
    for (const [i, [state, stateLayer, base, dropped]] of states.entries()) {
      const decls: Decls = new Map();
      const earlier = setInMedia[i] as Set<Property>;
      const atBp = layerDeclarations(lower, stateLayer, bpCtx);
      for (const [prop, value] of atBp) {
        const differs = dropped.has(prop)
          ? lowerDecls.get(prop) !== baseDecls.get(prop)
          : base.get(prop) !== value;
        if (differs || restated.has(prop)) decls.set(prop, value);
      }
      if (!desktopLayouts) {
        // Its rule in an earlier @media rule may hold declarations only those
        // layouts made (a column's stretch, then a row again on mobile).
        for (const prop of new Set([...base.keys(), ...earlier])) {
          if (!atBp.has(prop)) decls.set(prop, lowerDecls.get(prop) ?? RESET[prop] ?? 'initial');
        }
      }
      for (const prop of decls.keys()) {
        restated.add(prop);
        earlier.add(prop);
      }
      rules.push(rule(stateSelector(state, cls, force), decls, '  '));
    }
    const inner = rules.filter((r) => r !== '').join('\n\n');
    if (inner !== '') blocks.push(`@media (max-width: ${BREAKPOINTS[bp]}px) {\n${inner}\n}`);
  }
  return blocks.filter((block) => block !== '').join('\n\n');
}

function getNode(doc: CanvasDocument, id: NodeId): CanvasNode {
  if (!Object.hasOwn(doc.nodes, id)) {
    throw new StyleError('NODE_NOT_FOUND', `node ${id} does not exist`);
  }
  return doc.nodes[id] as CanvasNode;
}

export interface CompileNodeOptions {
  className: string;
  /**
   * Also match each state rule on `.<className>[data-lc-force="<state>"]`
   * (the canvas state preview). Default false; generated code never sets it.
   */
  forceStateAttribute?: boolean;
}

/** CSS for one node: base rule, then states, then tablet and mobile. '' when nothing applies. */
export function compileNodeCss(
  doc: CanvasDocument,
  nodeId: NodeId,
  { className, forceStateAttribute = false }: CompileNodeOptions,
): string {
  checkTokenNames(doc.tokens);
  const node = getNode(doc, nodeId);
  const parentId = findParent(doc, nodeId);
  const parent = parentId === undefined ? undefined : getNode(doc, parentId);
  return nodeCss(doc, node, parent, className, forceStateAttribute);
}

export interface CompileDocumentOptions {
  classNameFor(nodeId: NodeId): string;
}

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * CSS for every node reachable from a page or component root, in tree order
 * (pages, then components, each sorted by id; children in order). A node
 * reached twice, which only a broken document has, is compiled once. Throws
 * TOKEN_NAME_COLLISION when two tokens map to the same CSS variable.
 */
export function compileDocumentCss(
  doc: CanvasDocument,
  { classNameFor }: CompileDocumentOptions,
): string {
  checkTokenNames(doc.tokens);
  const roots = [
    ...Object.keys(doc.pages)
      .sort(byKey)
      .map((id) => doc.pages[id]?.root as NodeId),
    ...Object.keys(doc.components)
      .sort(byKey)
      .map((id) => doc.components[id]?.root as NodeId),
  ];
  const out: string[] = [];
  const seen = new Set<NodeId>();
  const stack: { id: NodeId; parent: LayoutSource | undefined }[] = roots
    .reverse()
    .map((id) => ({ id, parent: undefined }));
  while (stack.length > 0) {
    const { id, parent } = stack.pop() as { id: NodeId; parent: LayoutSource | undefined };
    if (seen.has(id)) continue;
    seen.add(id);
    const node = getNode(doc, id);
    const css = nodeCss(doc, node, parent, classNameFor(id));
    if (css !== '') out.push(css);
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ id: node.children[i] as NodeId, parent: node });
    }
  }
  return out.join('\n\n');
}
