import { z } from 'zod';
import type {
  Breakpoint,
  CanvasDocument,
  CanvasNode,
  ComponentDef,
  ComponentPropDef,
  ComponentRef,
  InteractionState,
  Layout,
  NodeMeta,
  Op,
  PackRef,
  Page,
  Patch,
  PropField,
  ResponsiveBreakpoint,
  Size,
  Style,
  StyleKey,
  TokenValue,
  Value,
  VariantDef,
  VariantStyles,
} from './types';

type FieldShape = Record<string, z.ZodType>;

const optionalFields = <S extends FieldShape>(shape: S) => {
  const out: Record<string, z.ZodType> = {};
  for (const [key, schema] of Object.entries(shape)) out[key] = schema.exactOptional();
  return out as { [K in keyof S]: z.ZodExactOptional<S[K]> };
};

const patchFields = <S extends FieldShape>(shape: S) => {
  const out: Record<string, z.ZodType> = {};
  for (const [key, schema] of Object.entries(shape)) out[key] = schema.nullable().exactOptional();
  return out as { [K in keyof S]: z.ZodExactOptional<z.ZodNullable<S[K]>> };
};

export const tokenRefSchema = z.strictObject({ token: z.string().min(1) });
export const bindRefSchema = z.strictObject({ bind: z.string().min(1) });
export const valueSchema = <T extends z.ZodType>(inner: T) =>
  z.union([inner, tokenRefSchema, bindRefSchema]);

export const breakpointSchema = z.enum(['desktop', 'tablet', 'mobile']);
export const responsiveBreakpointSchema = z.enum(['tablet', 'mobile']);
export const interactionStateSchema = z.enum(['hover', 'active', 'focus', 'disabled']);

export const componentRefSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('local'), id: z.string().min(1) }),
  z.strictObject({ source: z.literal('pack'), pack: z.string().min(1), name: z.string().min(1) }),
]);

export const sizeSchema = z.union([
  z.number(),
  z.literal('fill'),
  z.literal('hug'),
  z.templateLiteral([z.number(), '%']),
]);
const alignSchema = z.enum(['start', 'center', 'end', 'stretch']);
const justifySchema = z.enum(['start', 'center', 'end', 'space-between']);

export const layoutSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('stack'),
    direction: z.enum(['row', 'column']),
    gap: valueSchema(z.number()),
    align: alignSchema,
    justify: justifySchema,
    wrap: z.boolean(),
  }),
  z.strictObject({
    mode: z.literal('grid'),
    columns: z.string().min(1),
    rowGap: valueSchema(z.number()),
    columnGap: valueSchema(z.number()),
  }),
  z.strictObject({ mode: z.literal('free') }),
  z.strictObject({ mode: z.literal('none') }),
]);

const num = valueSchema(z.number());
const str = valueSchema(z.string());
export const styleFields = {
  width: sizeSchema,
  height: sizeSchema,
  minWidth: sizeSchema,
  maxWidth: sizeSchema,
  minHeight: sizeSchema,
  maxHeight: sizeSchema,
  x: z.number(),
  y: z.number(),
  paddingTop: num,
  paddingRight: num,
  paddingBottom: num,
  paddingLeft: num,
  background: str,
  color: str,
  borderColor: str,
  borderWidth: num,
  borderRadius: num,
  borderStyle: z.enum(['none', 'solid', 'dashed']),
  opacity: z.number().min(0).max(1),
  shadow: str,
  fontFamily: str,
  fontSize: num,
  lineHeight: num,
  letterSpacing: num,
  fontWeight: num,
  textAlign: z.enum(['left', 'center', 'right']),
  overflow: z.enum(['visible', 'hidden', 'auto']),
  zIndex: z.number().int(),
};
export const styleSchema = z.strictObject(optionalFields(styleFields));
export const stylePatchSchema = z.strictObject(patchFields(styleFields));

const metaFields = { name: z.string(), locked: z.boolean(), hidden: z.boolean() };
export const nodeMetaSchema = z.strictObject(optionalFields(metaFields));
export const nodeMetaPatchSchema = z.strictObject(patchFields(metaFields));

// Names that would reach Object.prototype when used as a record key (`nodes[id] = …`).
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
/** A non-empty id, record key or name that is safe to use as an object key. */
const safeName = z
  .string()
  .min(1)
  .refine((value) => !RESERVED_NAMES.has(value), { message: 'reserved name' });

/**
 * z.record whose keys are safeName. zod's record skips an own `__proto__` key
 * without checking it (the node or prop would silently vanish), so report it here.
 */
const safeRecord = <V extends z.ZodType>(value: V) =>
  z.preprocess(
    (input, ctx) => {
      if (typeof input === 'object' && input !== null && Object.hasOwn(input, '__proto__')) {
        ctx.addIssue({ code: 'custom', message: 'reserved name', path: ['__proto__'], input });
      }
      return input;
    },
    z.record(safeName, value),
  );

// Documents are stored as JSON, so a prop value may not be undefined. It may not
// be null either: null in a setProps patch deletes the prop, so a stored null
// could not be restored by an inverse op.
const propsRecord = safeRecord(z.unknown()).refine(
  (props) => Object.values(props).every((value) => value !== undefined && value !== null),
  {
    message: 'undefined and null are not prop values',
  },
);
const propsPatch = safeRecord(z.unknown()).refine(
  (props) => Object.values(props).every((value) => value !== undefined),
  {
    message: 'undefined is not a value (use null to delete a prop)',
  },
);

/** Axis → option → style. Which axes and options exist is checked against the component, not here. */
export const variantStylesSchema = safeRecord(safeRecord(styleSchema));

export const nodeSchema = z.strictObject({
  id: safeName,
  kind: z.enum(['frame', 'text', 'image', 'element', 'instance', 'code-island']),
  tag: z.string().min(1).exactOptional(),
  component: componentRefSchema.exactOptional(),
  text: z.string().exactOptional(),
  props: propsRecord,
  layout: layoutSchema,
  style: styleSchema,
  responsive: z
    .strictObject(optionalFields({ tablet: styleSchema, mobile: styleSchema }))
    .exactOptional(),
  responsiveLayout: z
    .strictObject(optionalFields({ tablet: layoutSchema, mobile: layoutSchema }))
    .exactOptional(),
  states: z
    .strictObject(
      optionalFields({
        hover: styleSchema,
        active: styleSchema,
        focus: styleSchema,
        disabled: styleSchema,
      }),
    )
    .exactOptional(),
  variantStyles: variantStylesSchema.exactOptional(),
  events: safeRecord(z.string()).exactOptional(),
  children: z.array(safeName),
  meta: nodeMetaSchema.exactOptional(),
  source: z
    .strictObject({
      file: z.string().min(1),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .exactOptional(),
});

export const tokenValueSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('color'), value: z.string().min(1) }),
  z.strictObject({ type: z.literal('number'), value: z.number(), unit: z.enum(['px', 'none']) }),
  z.strictObject({ type: z.literal('string'), value: z.string() }),
]);

export const pageSchema = z.strictObject({
  id: safeName,
  name: z.string().min(1),
  route: z.string().startsWith('/'),
  root: safeName,
});

const styleKeys = Object.keys(styleFields) as [StyleKey, ...StyleKey[]];
export const propFieldSchema = z
  .union([
    z.literal('text'),
    z.templateLiteral(['props.', z.string()]),
    z.templateLiteral(['style.', z.enum(styleKeys)]),
  ])
  .refine((field) => !field.startsWith('props.') || safeName.safeParse(field.slice(6)).success, {
    message: 'props.<name> needs a non-empty, non-reserved name',
  });

export const componentPropDefSchema = z.strictObject({
  name: safeName,
  target: z.strictObject({ node: safeName, field: propFieldSchema }),
});

/** Names, option counts and the default are checked by the ops and validateDocument. */
export const variantDefSchema = z.strictObject({
  name: safeName,
  options: z.array(z.string()),
  default: z.string(),
});

export const componentDefSchema = z.strictObject({
  id: safeName,
  name: z.string().min(1),
  root: safeName,
  props: z.array(componentPropDefSchema),
  variants: z.array(variantDefSchema).exactOptional(),
});

/**
 * Documents saved before M3 have no `props` on their components; reading one
 * fills in []. Ops still require `props` (the server stores ops as sent).
 */
const storedComponentDefSchema = componentDefSchema.extend({
  props: z.array(componentPropDefSchema).default([]),
});

/** The shape only: the version, adapter and hash rules are checked by setPack and validateDocument. */
export const packRefSchema = z.strictObject({
  version: z.string(),
  adapter: z.string(),
  sha256: z.string(),
  cssSha256: z.string().exactOptional(),
});

export const documentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  pages: safeRecord(pageSchema),
  nodes: safeRecord(nodeSchema),
  components: safeRecord(storedComponentDefSchema),
  tokens: safeRecord(tokenValueSchema),
  packs: safeRecord(packRefSchema).exactOptional(),
});

const id = z.string().min(1);
// Negative indexes pass the schema so applyOp can report INDEX_OUT_OF_RANGE.
const index = z.number().int();

export const opSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('insert'), parent: id, index, nodes: z.array(nodeSchema).min(1) }),
  z.strictObject({ t: z.literal('remove'), id }),
  z.strictObject({ t: z.literal('move'), id, parent: id, index }),
  z
    .strictObject({
      t: z.literal('setStyle'),
      id,
      bp: responsiveBreakpointSchema.exactOptional(),
      state: interactionStateSchema.exactOptional(),
      variant: z.strictObject({ axis: safeName, option: safeName }).exactOptional(),
      patch: stylePatchSchema,
    })
    .refine((op) => op.bp === undefined || op.state === undefined, {
      message: 'bp and state cannot be combined in M1',
      path: ['state'],
    })
    .refine((op) => op.variant === undefined || (op.bp === undefined && op.state === undefined), {
      message: 'variant cannot be combined with bp or state',
      path: ['variant'],
    }),
  z
    .strictObject({
      t: z.literal('setLayout'),
      id,
      bp: responsiveBreakpointSchema.exactOptional(),
      layout: layoutSchema.nullable(),
    })
    .refine((op) => op.bp !== undefined || op.layout !== null, {
      message: 'only a breakpoint layout can be removed (null needs bp)',
      path: ['layout'],
    }),
  z.strictObject({ t: z.literal('setText'), id, text: z.string().nullable() }),
  z.strictObject({ t: z.literal('setProps'), id, patch: propsPatch }),
  z.strictObject({ t: z.literal('setEvent'), id, event: safeName, handler: z.string().nullable() }),
  z.strictObject({ t: z.literal('setMeta'), id, patch: nodeMetaPatchSchema }),
  z.strictObject({ t: z.literal('setToken'), name: safeName, value: tokenValueSchema.nullable() }),
  z.strictObject({ t: z.literal('renameToken'), from: safeName, to: safeName }),
  // The id rules are checked by setPack (INVALID_PACK_REF).
  z.strictObject({ t: z.literal('setPack'), id: z.string(), ref: packRefSchema.nullable() }),
  z.strictObject({ t: z.literal('addPage'), page: pageSchema, nodes: z.array(nodeSchema).min(1) }),
  z.strictObject({ t: z.literal('removePage'), id }),
  z.strictObject({
    t: z.literal('addComponent'),
    component: componentDefSchema,
    nodes: z.array(nodeSchema).min(1),
  }),
  z.strictObject({ t: z.literal('removeComponent'), id }),
  z.strictObject({
    t: z.literal('setComponent'),
    id,
    patch: z.strictObject({
      name: z.string().min(1).exactOptional(),
      props: z.array(componentPropDefSchema).exactOptional(),
      variants: z.array(variantDefSchema).exactOptional(),
    }),
    variantStyles: safeRecord(variantStylesSchema.nullable()).exactOptional(),
    instanceProps: safeRecord(propsPatch).exactOptional(),
  }),
]);

// ---------------------------------------------------------------------------
// Compile-time drift check: each schema's inferred type must equal the
// hand-written type in types.ts in both directions, or typecheck fails here.

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;

export type SchemaTypeChecks = [
  Assert<Same<z.infer<ReturnType<typeof valueSchema<z.ZodNumber>>>, Value<number>>>,
  Assert<Same<z.infer<typeof breakpointSchema>, Breakpoint>>,
  Assert<Same<z.infer<typeof responsiveBreakpointSchema>, ResponsiveBreakpoint>>,
  Assert<Same<z.infer<typeof interactionStateSchema>, InteractionState>>,
  Assert<Same<z.infer<typeof componentRefSchema>, ComponentRef>>,
  Assert<Same<z.infer<typeof sizeSchema>, Size>>,
  Assert<Same<z.infer<typeof layoutSchema>, Layout>>,
  Assert<Same<z.infer<typeof styleSchema>, Style>>,
  Assert<Same<z.infer<typeof stylePatchSchema>, Patch<Style>>>,
  Assert<Same<z.infer<typeof nodeMetaSchema>, NodeMeta>>,
  Assert<Same<z.infer<typeof nodeMetaPatchSchema>, Patch<NodeMeta>>>,
  Assert<Same<z.infer<typeof nodeSchema>, CanvasNode>>,
  Assert<Same<z.infer<typeof tokenValueSchema>, TokenValue>>,
  Assert<Same<z.infer<typeof packRefSchema>, PackRef>>,
  Assert<Same<z.infer<typeof pageSchema>, Page>>,
  Assert<Same<z.infer<typeof propFieldSchema>, PropField>>,
  Assert<Same<z.infer<typeof componentPropDefSchema>, ComponentPropDef>>,
  Assert<Same<z.infer<typeof variantDefSchema>, VariantDef>>,
  Assert<Same<z.infer<typeof variantStylesSchema>, VariantStyles>>,
  Assert<Same<z.infer<typeof componentDefSchema>, ComponentDef>>,
  Assert<Same<z.infer<typeof storedComponentDefSchema>, ComponentDef>>,
  Assert<Same<z.infer<typeof documentSchema>, CanvasDocument>>,
  Assert<Same<z.infer<typeof opSchema>, Op>>,
];
