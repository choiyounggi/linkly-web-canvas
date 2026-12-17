// Canvas IR: the document model every editor action, codegen run and import
// goes through. schema.ts holds the matching zod schemas and fails typecheck
// when the two drift apart.

export type NodeId = string;
export type Breakpoint = 'desktop' | 'tablet' | 'mobile';
export type ResponsiveBreakpoint = Exclude<Breakpoint, 'desktop'>;
export type InteractionState = 'hover' | 'active' | 'focus' | 'disabled';

export type TokenRef = { token: string };
/** One row of example data: primitive values only. */
export type SampleRow = Record<string, string | number | boolean | null>;
/** Example data for a bound data prop: one row, or a list of rows (see samples.ts for the limits). */
export type SampleValue = SampleRow | SampleRow[];
/**
 * A data binding. `sample` (what the canvas shows and the generated types
 * follow until real data arrives) is allowed only on a value in `node.props`.
 */
export type BindRef = { bind: string; sample?: SampleValue };
/** A fixed value, a design-token reference, or a data binding (without a sample). */
export type Value<T> = T | TokenRef | Pick<BindRef, 'bind'>;

export type ComponentRef =
  { source: 'local'; id: string } | { source: 'pack'; pack: string; name: string };

/** A number is px. */
export type Size = number | 'fill' | 'hug' | `${number}%`;
export type Align = 'start' | 'center' | 'end' | 'stretch';
export type Justify = 'start' | 'center' | 'end' | 'space-between';

export type Layout =
  | {
      mode: 'stack';
      direction: 'row' | 'column';
      gap: Value<number>;
      align: Align;
      justify: Justify;
      wrap: boolean;
    }
  | { mode: 'grid'; columns: string; rowGap: Value<number>; columnGap: Value<number> }
  /** Children are placed by style.x / style.y. */
  | { mode: 'free' }
  /** A node without children (text, image, …). */
  | { mode: 'none' };

export interface Style {
  width?: Size;
  height?: Size;
  minWidth?: Size;
  maxWidth?: Size;
  minHeight?: Size;
  maxHeight?: Size;
  /** Only meaningful when the parent's layout is free. */
  x?: number;
  y?: number;
  paddingTop?: Value<number>;
  paddingRight?: Value<number>;
  paddingBottom?: Value<number>;
  paddingLeft?: Value<number>;
  background?: Value<string>;
  color?: Value<string>;
  borderColor?: Value<string>;
  borderWidth?: Value<number>;
  borderRadius?: Value<number>;
  borderStyle?: 'none' | 'solid' | 'dashed';
  /** 0..1 */
  opacity?: number;
  shadow?: Value<string>;
  fontFamily?: Value<string>;
  fontSize?: Value<number>;
  lineHeight?: Value<number>;
  letterSpacing?: Value<number>;
  fontWeight?: Value<number>;
  textAlign?: 'left' | 'center' | 'right';
  overflow?: 'visible' | 'hidden' | 'auto';
  zIndex?: number;
}

export type NodeKind = 'frame' | 'text' | 'image' | 'element' | 'instance' | 'code-island';

export interface NodeMeta {
  name?: string;
  locked?: boolean;
  hidden?: boolean;
}

export interface CanvasNode {
  id: NodeId;
  kind: NodeKind;
  tag?: string;
  /** Required when kind === 'instance'. */
  component?: ComponentRef;
  /** Used when kind === 'text'. */
  text?: string;
  props: Record<string, Value<unknown>>;
  layout: Layout;
  style: Style;
  responsive?: Partial<Record<ResponsiveBreakpoint, Style>>;
  /**
   * The whole layout this node uses from a breakpoint down (mobile falls back
   * to tablet, then to `layout`). Never mode 'none', and absent on an instance
   * and on a node whose `layout` is 'none' (INVALID_RESPONSIVE_LAYOUT).
   */
  responsiveLayout?: Partial<Record<ResponsiveBreakpoint, Layout>>;
  states?: Partial<Record<InteractionState, Style>>;
  /**
   * Only on a node inside a local component's tree: axis name → option →
   * the style that option adds over `style` (see ComponentDef.variants).
   */
  variantStyles?: VariantStyles;
  /** Event name → JS identifier, e.g. { onClick: 'onCreate' }. */
  events?: Record<string, string>;
  children: NodeId[];
  meta?: NodeMeta;
  source?: { file: string; start: number; end: number };
}

export type TokenValue =
  | { type: 'color'; value: string }
  | { type: 'number'; value: number; unit: 'px' | 'none' }
  | { type: 'string'; value: string };

export interface Page {
  id: string;
  name: string;
  route: string;
  root: NodeId;
}

export type StyleKey = keyof Style;
/** A value inside one node of a component tree that an instance may override. */
export type PropField = 'text' | `props.${string}` | `style.${StyleKey}`;

/**
 * One prop a component exposes. Its default is the current value of
 * `target.field` on `target.node` in the component tree (not stored here).
 */
export interface ComponentPropDef {
  /** A JS identifier, unique within the component. */
  name: string;
  target: { node: NodeId; field: PropField };
}

/**
 * One variant axis of a component, e.g. { name: 'size', options: ['sm', 'md'],
 * default: 'md' }. `name` is a prop name no other axis or exposed prop of the
 * component has (case ignored); 2 to 8 options, each a letter then up to 31
 * letters or digits, unique ignoring case; `default` is one of them.
 */
export interface VariantDef {
  name: string;
  options: string[];
  default: string;
}

/** Axis name → option → the style that option adds. */
export type VariantStyles = Record<string, Record<string, Style>>;

/**
 * A local component. Its tree lives in `doc.nodes` as a separate root. An
 * instance is a node with kind 'instance', component { source: 'local', id },
 * no children, and only the overridden values in `props[name]` (an axis
 * name holds the chosen option); its `style` places it where it sits (x, y,
 * width, height, …).
 */
export interface ComponentDef {
  id: string;
  name: string;
  root: NodeId;
  props: ComponentPropDef[];
  /** At most 3 axes; absent rather than empty. */
  variants?: VariantDef[];
}

export interface CanvasDocument {
  schemaVersion: 1;
  pages: Record<string, Page>;
  nodes: Record<NodeId, CanvasNode>;
  /** Extended in M3. May be empty in M1. */
  components: Record<string, ComponentDef>;
  /** Keys such as 'color.primary', 'space.4'. */
  tokens: Record<string, TokenValue>;
  /**
   * The packs this project pins, by pack id (no spaces, 1 to 214 characters,
   * not the built-in `@linkly/ui-kit`). Absent rather than empty.
   */
  packs?: Record<string, PackRef>;
}

/** One pinned pack: the exact build a project's instances of that pack came from. */
export interface PackRef {
  /** The pack's exact version, e.g. `1.2.3` or `1.0.0-beta.1` (no range or tag). */
  version: string;
  /** Exact version of the adapter that built the pack. */
  adapter: string;
  /** SHA-256 of the pack's code: 64 lowercase hex characters. */
  sha256: string;
  /** SHA-256 of the pack's CSS, when it has any. */
  cssSha256?: string;
}

/** A partial update where `null` deletes the key. */
export type Patch<T> = { [K in keyof T]?: T[K] | null };

export type InsertOp = { t: 'insert'; parent: NodeId; index: number; nodes: CanvasNode[] };
export type RemoveOp = { t: 'remove'; id: NodeId };
export type MoveOp = { t: 'move'; id: NodeId; parent: NodeId; index: number };
export type SetStyleOp = {
  t: 'setStyle';
  id: NodeId;
  bp?: ResponsiveBreakpoint;
  state?: InteractionState;
  /** The variant layer of a node inside a component tree; not combined with bp or state. */
  variant?: { axis: string; option: string };
  patch: Patch<Style>;
};
/**
 * Without `bp`, sets the base `layout` (null is refused). With `bp`, sets that
 * breakpoint's `responsiveLayout` (null removes it).
 */
export type SetLayoutOp = {
  t: 'setLayout';
  id: NodeId;
  bp?: ResponsiveBreakpoint;
  layout: Layout | null;
};
/** `null` removes the text. */
export type SetTextOp = { t: 'setText'; id: NodeId; text: string | null };
export type SetPropsOp = { t: 'setProps'; id: NodeId; patch: Record<string, unknown> };
export type SetEventOp = { t: 'setEvent'; id: NodeId; event: string; handler: string | null };
export type SetMetaOp = { t: 'setMeta'; id: NodeId; patch: Patch<NodeMeta> };
/**
 * `null` deletes (TOKEN_IN_USE while referenced). A new name must pass
 * isValidTokenName and not become another token's CSS variable; a token in
 * use keeps its `type` (TOKEN_TYPE_IN_USE).
 */
export type SetTokenOp = { t: 'setToken'; name: string; value: TokenValue | null };
/** Moves token `from` to the name `to` and points every reference in the document at it. */
export type RenameTokenOp = { t: 'renameToken'; from: string; to: string };
/**
 * Pins pack `id` at `ref`; `null` unpins it (PACK_IN_USE while an instance
 * uses the pack). A bad id or ref fails with INVALID_PACK_REF.
 */
export type SetPackOp = { t: 'setPack'; id: string; ref: PackRef | null };
/** nodes[0] is the page root; the rest are all of its descendants. */
export type AddPageOp = { t: 'addPage'; page: Page; nodes: CanvasNode[] };
export type RemovePageOp = { t: 'removePage'; id: string };
/** nodes[0] is `component.root`; the rest are all of its descendants. */
export type AddComponentOp = { t: 'addComponent'; component: ComponentDef; nodes: CanvasNode[] };
/** Fails with COMPONENT_IN_USE while any instance of the component exists. */
export type RemoveComponentOp = { t: 'removeComponent'; id: string };
/**
 * A prop dropped from `props` is also removed from every instance that
 * overrode it; an axis or option dropped from `variants` (`[]` removes them
 * all) also drops its node variant styles and the instance values that chose
 * it. `variantStyles` then replaces the variantStyles of nodes in the
 * component tree (null deletes them) and `instanceProps` applies a
 * setProps-style patch (null deletes) to instances of this component; the
 * inverse uses both to put back what was removed, so a single op undoes the
 * whole change.
 */
export type SetComponentOp = {
  t: 'setComponent';
  id: string;
  patch: { name?: string; props?: ComponentPropDef[]; variants?: VariantDef[] };
  variantStyles?: Record<NodeId, VariantStyles | null>;
  instanceProps?: Record<NodeId, Record<string, unknown>>;
};

export type Op =
  | InsertOp
  | RemoveOp
  | MoveOp
  | SetStyleOp
  | SetLayoutOp
  | SetTextOp
  | SetPropsOp
  | SetEventOp
  | SetMetaOp
  | SetTokenOp
  | RenameTokenOp
  | SetPackOp
  | AddPageOp
  | RemovePageOp
  | AddComponentOp
  | RemoveComponentOp
  | SetComponentOp;

export type OpType = Op['t'];
