// Component manifests and packs. The palette, property panel, canvas and code
// generator read only these. schema.ts holds the matching zod schemas and
// fails typecheck when the two drift apart.

import type { Size } from '@linkly/ir';

interface PropSpecBase {
  label?: string;
  description?: string;
}

/** `string` props: a text input. */
export interface TextPropSpec extends PropSpecBase {
  type: 'text';
  default?: string;
  multiline?: boolean;
}

/** String unions such as `'sm' | 'md' | 'lg'`: a choice. `default` must be one of `options`. */
export interface EnumPropSpec extends PropSpecBase {
  type: 'enum';
  /** At least one, no duplicates. */
  options: string[];
  default?: string;
}

/** `boolean` props: a toggle. */
export interface BooleanPropSpec extends PropSpecBase {
  type: 'boolean';
  default?: boolean;
}

/** `number` props: a number input. `min ≤ default ≤ max`, `step > 0`. */
export interface NumberPropSpec extends PropSpecBase {
  type: 'number';
  default?: number;
  min?: number;
  max?: number;
  step?: number;
}

/** `ReactNode` props: a drop area on the canvas. `allow` lists component names. */
export interface SlotPropSpec extends PropSpecBase {
  type: 'slot';
  allow?: string[];
}

/** Callback props: a handler-name input. `signature` is the TS type, e.g. `(row: Row) => void`. */
export interface EventPropSpec extends PropSpecBase {
  type: 'event';
  signature: string;
}

export type DataFieldType = 'string' | 'number' | 'boolean';

/** Array and object props: sample data and a binding. */
export interface DataPropSpec extends PropSpecBase {
  type: 'data';
  shape: 'array' | 'object';
  fields?: Record<string, DataFieldType>;
  /**
   * Another `shape: 'array'` data prop of the same manifest whose fields
   * include `key: 'string'` (Table `rows` → `columns`). While this prop's
   * binding has no example data, the generated type has one string field per
   * `key` of that prop's value.
   */
  fieldsFrom?: string;
}

export type PropSpec =
  | TextPropSpec
  | EnumPropSpec
  | BooleanPropSpec
  | NumberPropSpec
  | SlotPropSpec
  | EventPropSpec
  | DataPropSpec;

export type PropSpecType = PropSpec['type'];

export interface SlotSpec {
  allow?: string[];
}

/** Where the node's style goes: a CSS Modules class, an `sx`/`style` prop, or a wrapping `div`. */
export type StyleTarget = 'className' | 'sx' | 'style' | 'wrapper';

export interface ComponentManifest {
  /** PascalCase: `^[A-Z][A-Za-z0-9]*$`. Unique within its pack. */
  name: string;
  /** Display name in the palette, e.g. `버튼`; `name` when absent. Searched along with `name`. */
  label?: string;
  category: string;
  /** Import path in generated code, e.g. `@/components/DataGrid`. */
  importPath: string;
  /** Named export to import; `name` when absent. */
  exportName?: string;
  /** Keys are JS identifiers other than `__proto__`, `constructor` and `prototype`. */
  props: Record<string, PropSpec>;
  /** Same key rules as `props`; a name may not be both a prop and a slot. */
  slots?: Record<string, SlotSpec>;
  style: { target: StyleTarget };
  defaultSize: { width: Size; height: Size };
  canHaveChildren: boolean;
  description?: string;
}

/** What `defineComponent` returns: the component itself and its checked manifest. */
export interface RegisteredComponent<C = unknown> {
  component: C;
  manifest: ComponentManifest;
}

/** A Provider the generated app root wraps around everything. */
export interface ProviderSpec {
  importPath: string;
  exportName: string;
  /** Keys match `^[A-Za-z_][A-Za-z0-9_-]*$` (e.g. `data-testid`), not `__proto__`, `constructor`, `prototype`. JSON values only. */
  props?: Record<string, unknown>;
  /**
   * The prop that gets the pack's theme object (`theme` for MUI's
   * ThemeProvider). A JS identifier, not `children` and not a key of `props`;
   * the pack must have `theme`.
   */
  themeProp?: string;
}

/** The kind of design token a theme field takes. */
export type ThemeValueType = 'color' | 'number' | 'string';

/**
 * How design tokens become the library's theme object, as data (it crosses
 * iframe and worker boundaries). See `buildTheme`.
 */
export interface ThemeSpec {
  /**
   * The function the generated `src/design/theme.ts` passes the built object
   * to (MUI `createTheme` from `@mui/material/styles`). Without it the object
   * itself is the theme.
   */
  factory?: { importPath: string; exportName: string };
  /**
   * A dot path inside the theme object (`palette.primary.main`: 1 to 6 JS
   * identifiers, no path the start of another) → the design token whose value
   * goes there and the kind of token the field takes.
   */
  map: Record<string, { token: string; type: ThemeValueType }>;
}

/**
 * Source files the generated project copies. Keys are paths from the
 * generated project's root (`src/design/components/Button.tsx`,
 * `src/lib/utils.ts`, `components.json`), values the file contents. A used
 * component whose importPath is `@/<p>` gets `src/<p>.tsx`, `src/<p>.ts`,
 * `src/<p>/index.tsx` or `src/<p>/index.ts` (the first one present), and so
 * does each `@/<p>` a copied file imports; `always` and `globalCss` are
 * copied whenever the pack is used. npm library packs have no source and use
 * `dependencies` only.
 */
export interface PackSource {
  /**
   * Keys: `src/…` `.tsx`, `.ts` or `.css` paths with no `.`/`..` segment, or
   * one of the root files `components.json` and `postcss.config.mjs`. Values are not empty.
   */
  files: Record<string, string>;
  /** Keys of `files` copied whenever the pack is used (`src/lib/utils.ts`, `components.json`). */
  always?: string[];
  /** `.css` keys of `files`, imported by the app root in this order. */
  globalCss?: string[];
}

export interface ComponentPack<C = unknown> {
  /** e.g. `@linkly/ui-kit`, `project`, `mui`. */
  id: string;
  /** An exact version, e.g. `1.2.0` or `1.0.0-beta.1` (isExactVersion). */
  version: string;
  components: RegisteredComponent<C>[];
  providers?: ProviderSpec[];
  /** Added to the generated project's package.json; every value an exact version. */
  dependencies: Record<string, string>;
  /** Turns design tokens into the library's theme object (see `buildTheme`). */
  theme?: ThemeSpec;
  /**
   * CSS variables of the library that design tokens fill (shadcn `--primary`
   * ← `color.primary`), as `packCssVars` writes them. Keys match
   * `^--[a-z][a-z0-9-]*$`. A variable whose token is missing or unusable (a
   * number without the unit px, too) keeps the library's own default.
   */
  cssVars?: Record<string, { token: string; type: ThemeValueType }>;
  /** Component sources copied into the generated project. */
  source?: PackSource;
}

/** A pack component reference, the same shape as IR `{ source: 'pack' }` without `source`. */
export interface PackComponentRef {
  pack: string;
  name: string;
}

/** A registered component together with the id of the pack it came from. */
export interface RegistryEntry<C = unknown> extends RegisteredComponent<C> {
  pack: string;
}
