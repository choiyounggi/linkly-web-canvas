// The messages the editor and the canvas runtime iframe send each other with
// postMessage. Both sides check every message they receive with these schemas
// and drop (with one console.warn) anything that does not match.
//
// This file is the only part of the runtime the editor may import
// (dependency rule editor-canvas-runtime-protocol-only), so it imports zod and
// @linkly/ir only: no React, no renderer, no packs.
import { documentSchema, opSchema, sizeSchema } from '@linkly/ir';
import { z } from 'zod';

export const CHANNEL = 'linkly-canvas';
export const PROTOCOL_VERSION = 1;

const nodeIdSchema = z.string().min(1);

/** Fields every message carries; a message from another channel or version is not ours. */
const envelope = {
  channel: z.literal(CHANNEL),
  v: z.literal(PROTOCOL_VERSION),
};

// ---------------------------------------------------------------------------
// Palette entries: the serializable part of a pack manifest. The prop specs
// mirror @linkly/registry's PropSpec (this file may not import the registry);
// a type test in protocol.test.ts fails when the two drift apart.

const propBase = {
  label: z.string().exactOptional(),
  description: z.string().exactOptional(),
};

export const palettePropSpecSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...propBase,
    type: z.literal('text'),
    default: z.string().exactOptional(),
    multiline: z.boolean().exactOptional(),
  }),
  z.strictObject({
    ...propBase,
    type: z.literal('enum'),
    options: z.array(z.string()),
    default: z.string().exactOptional(),
  }),
  z.strictObject({ ...propBase, type: z.literal('boolean'), default: z.boolean().exactOptional() }),
  z.strictObject({
    ...propBase,
    type: z.literal('number'),
    default: z.number().exactOptional(),
    min: z.number().exactOptional(),
    max: z.number().exactOptional(),
    step: z.number().exactOptional(),
  }),
  z.strictObject({
    ...propBase,
    type: z.literal('slot'),
    allow: z.array(z.string()).exactOptional(),
  }),
  z.strictObject({ ...propBase, type: z.literal('event'), signature: z.string() }),
  z.strictObject({
    ...propBase,
    type: z.literal('data'),
    shape: z.enum(['array', 'object']),
    fields: z.record(z.string(), z.enum(['string', 'number', 'boolean'])).exactOptional(),
  }),
]);
export type PalettePropSpec = z.infer<typeof palettePropSpecSchema>;

export const paletteEntrySchema = z.strictObject({
  pack: z.string().min(1),
  name: z.string().min(1),
  label: z.string().exactOptional(),
  category: z.string(),
  description: z.string().exactOptional(),
  defaultSize: z.strictObject({ width: sizeSchema, height: sizeSchema }),
  canHaveChildren: z.boolean(),
  props: z.record(z.string(), palettePropSpecSchema),
});
export type PaletteEntry = z.infer<typeof paletteEntrySchema>;

// ---------------------------------------------------------------------------
// Editor → runtime. `docVersion` is the editor store's docVersion: `load` sets
// it, and each `applyOps` must carry exactly the previous one + 1.

/** No page in the document: the runtime draws nothing. */
const rootIdSchema = nodeIdSchema.nullable();

export const loadMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('load'),
  doc: documentSchema,
  rootId: rootIdSchema,
  docVersion: z.number().int().nonnegative(),
});

export const applyOpsMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('applyOps'),
  ops: z.array(opSchema).min(1),
  docVersion: z.number().int().positive(),
});

export const setRootMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('setRoot'),
  rootId: rootIdSchema,
});

/** x and y in the iframe's viewport (CSS px). */
export const hitTestMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('hitTest'),
  requestId: z.number().int().nonnegative(),
  x: z.number(),
  y: z.number(),
});

export const editorMessageSchema = z.discriminatedUnion('type', [
  loadMessageSchema,
  applyOpsMessageSchema,
  setRootMessageSchema,
  hitTestMessageSchema,
]);
export type EditorMessage = z.infer<typeof editorMessageSchema>;

// ---------------------------------------------------------------------------
// Runtime → editor.

const pxSchema = z.number().finite();

/** Document coordinates (scroll included) of a node's first element, in CSS px. */
export const rectSchema = z.strictObject({
  x: pxSchema,
  y: pxSchema,
  width: pxSchema.nonnegative(),
  height: pxSchema.nonnegative(),
});
export type Rect = z.infer<typeof rectSchema>;

export const readyMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('ready'),
  palette: z.array(paletteEntrySchema),
});

/**
 * `full: true` replaces every rect the editor holds (after load and setRoot);
 * `full: false` changes only the listed nodes and drops `removed`.
 */
export const rectsMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('rects'),
  docVersion: z.number().int().nonnegative(),
  full: z.boolean(),
  rects: z.record(nodeIdSchema, rectSchema),
  removed: z.array(nodeIdSchema),
  contentHeight: pxSchema.nonnegative(),
});

/** Node ids under the point, innermost first. */
export const hitMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('hit'),
  requestId: z.number().int().nonnegative(),
  nodeIds: z.array(nodeIdSchema),
});

export const errorMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('error'),
  scope: z.enum(['op', 'render', 'message']),
  nodeId: nodeIdSchema.exactOptional(),
  code: z.string().exactOptional(),
  message: z.string(),
});

/** The runtime lost track of the document; the editor answers with `load`. */
export const needLoadMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('needLoad'),
});

export const runtimeMessageSchema = z.discriminatedUnion('type', [
  readyMessageSchema,
  rectsMessageSchema,
  hitMessageSchema,
  errorMessageSchema,
  needLoadMessageSchema,
]);
export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;

// ---------------------------------------------------------------------------

/** A message body without the envelope; `message()` adds it. */
type Body<M> = M extends unknown ? Omit<M, 'channel' | 'v'> : never;
export type EditorMessageBody = Body<EditorMessage>;
export type RuntimeMessageBody = Body<RuntimeMessage>;

/** Adds `channel` and `v` to a message body. */
export function message<M extends EditorMessageBody | RuntimeMessageBody>(
  body: M,
): M & { channel: typeof CHANNEL; v: typeof PROTOCOL_VERSION } {
  return { channel: CHANNEL, v: PROTOCOL_VERSION, ...body };
}

/** The first problem zod found, as one short line for console.warn. */
export function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return 'invalid message';
  const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
  return `${path}: ${issue.message}`;
}
