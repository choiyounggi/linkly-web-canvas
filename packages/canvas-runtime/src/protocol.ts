// The messages the editor and the canvas runtime iframe send each other with
// postMessage. Both sides check every message they receive with these schemas
// and drop (with one console.warn) anything that does not match.
//
// This file is the only part of the runtime the editor may import
// (dependency rule editor-canvas-runtime-protocol-only), so it imports zod and
// @linkly/ir only: no React, no renderer, no packs.
import {
  documentSchema,
  interactionStateSchema,
  opSchema,
  packRefSchema,
  sizeSchema,
} from '@linkly/ir';
import { z } from 'zod';

export const CHANNEL = 'linkly-canvas';
export const PROTOCOL_VERSION = 1;

const nodeIdSchema = z.string().min(1);

/** Fields every message carries; a message from another channel or version is not ours. */
const envelope = {
  channel: z.literal(CHANNEL),
  v: z.literal(PROTOCOL_VERSION),
};

/**
 * Runtime messages also carry the one-time `nonce` the editor put in this
 * iframe's URL. A page the iframe was navigated to does not know it, so the
 * editor can tell the runtime it created from anything else in that frame.
 */
const runtimeEnvelope = {
  ...envelope,
  nonce: z.string().min(1),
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
    fieldsFrom: z.string().exactOptional(),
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

/**
 * The prop in-place text editing changes on a pack component: the first of
 * `text`, `label` and `children` (shadcn's Button) that is a text prop; null
 * when none is.
 */
export function textEditProp(props: Readonly<Record<string, PalettePropSpec>>): string | null {
  for (const name of ['text', 'label', 'children']) {
    if (Object.hasOwn(props, name) && props[name]?.type === 'text') return name;
  }
  return null;
}

/** The longest text one in-place edit may send back. */
export const TEXT_EDIT_MAX_LENGTH = 10000;

// ---------------------------------------------------------------------------
// Editor → runtime. `docVersion` is the editor store's docVersion: `load` sets
// it, and each `applyOps` must carry exactly the previous one + 1.

/** No page in the document: the runtime draws nothing. */
const rootIdSchema = nodeIdSchema.nullable();

/** Counts the editor's `load`s; the runtime echoes it in `rects`. */
const loadIdSchema = z.number().int().nonnegative();

export const loadMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('load'),
  doc: documentSchema,
  rootId: rootIdSchema,
  docVersion: z.number().int().nonnegative(),
  loadId: loadIdSchema,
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

/**
 * Starts in-place text editing of a node: the runtime lays an editable copy
 * over it and answers with `textEditEnd` when the edit ends, or at once when it
 * cannot edit that node.
 */
export const startTextEditMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('startTextEdit'),
  id: nodeIdSchema,
});

/** Ends the current text edit without keeping it (`textEditEnd` with committed: false). */
export const cancelTextEditMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('cancelTextEdit'),
});

/**
 * Draws node `id` as if in `state` (the inspector's state tab), until the next
 * forceState. A null in either field shows every node in its own state; an id
 * the runtime does not draw is ignored.
 */
export const forceStateMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('forceState'),
  id: nodeIdSchema.nullable(),
  state: interactionStateSchema.nullable(),
});

/**
 * Draws the component original being shown with these options (axis name →
 * option), as an instance choosing them would look; an axis left out uses
 * its default. null draws the base style. Kept across document changes until
 * the next previewVariant; ignored while the root is not a component's.
 */
export const previewVariantMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('previewVariant'),
  choice: z.record(z.string().min(1), z.string().min(1)).nullable(),
});

/** One pinned pack's files, as the editor fetched them for `loadPacks`. */
export const packFilesSchema = z.strictObject({
  id: z.string().min(1),
  ref: packRefSchema,
  /** `pack.js`, checked against `ref.sha256` before it runs. */
  code: z.string(),
  /** `pack.css`, sent only when `ref.cssSha256` pins one. */
  css: z.string().exactOptional(),
  /** `pack.json`, unchecked: the runtime checks it with componentPackSchema. */
  data: z.unknown(),
});
export type PackFiles = z.infer<typeof packFilesSchema>;

/**
 * Every pack the document pins (ui-kit aside), each once. A pack the runtime
 * loaded before and this list leaves out is removed; one listed with the ref
 * it already has is kept as it is. The runtime answers with `packsLoaded`.
 */
export const loadPacksMessageSchema = z.strictObject({
  ...envelope,
  type: z.literal('loadPacks'),
  packs: z
    .array(packFilesSchema)
    .refine(
      (packs) => new Set(packs.map(({ id }) => id)).size === packs.length,
      'lists a pack id twice',
    ),
});

export const editorMessageSchema = z.discriminatedUnion('type', [
  loadMessageSchema,
  applyOpsMessageSchema,
  setRootMessageSchema,
  hitTestMessageSchema,
  startTextEditMessageSchema,
  cancelTextEditMessageSchema,
  forceStateMessageSchema,
  previewVariantMessageSchema,
  loadPacksMessageSchema,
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
  ...runtimeEnvelope,
  type: z.literal('ready'),
  palette: z.array(paletteEntrySchema),
});

/**
 * `full: true` replaces every rect the editor holds (after load and setRoot);
 * `full: false` changes only the listed nodes and drops `removed`. `loadId` is
 * the one of the `load` the rects were measured after (0 before any load): the
 * editor drops rects of a document it has since replaced.
 */
export const rectsMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('rects'),
  loadId: loadIdSchema,
  docVersion: z.number().int().nonnegative(),
  full: z.boolean(),
  rects: z.record(nodeIdSchema, rectSchema),
  removed: z.array(nodeIdSchema),
  contentHeight: pxSchema.nonnegative(),
});

/** Node ids under the point, innermost first. */
export const hitMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('hit'),
  requestId: z.number().int().nonnegative(),
  nodeIds: z.array(nodeIdSchema),
});

/**
 * `code` of the `error { scope: 'message' }` the runtime sends when it refuses
 * a `load`: it still shows the previous document (or nothing), so the editor
 * stops treating the canvas as working.
 */
export const INVALID_LOAD_CODE = 'invalid-load';

/**
 * scope 'pack': a loaded pack misbehaved while drawing (its theme could not be
 * built); the canvas still draws, without that theme.
 */
export const errorMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('error'),
  scope: z.enum(['op', 'render', 'message', 'pack']),
  nodeId: nodeIdSchema.exactOptional(),
  code: z.string().exactOptional(),
  message: z.string(),
});

/** The runtime lost track of the document; the editor answers with `load`. */
export const needLoadMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('needLoad'),
});

/**
 * A text edit ended. committed: Enter or leaving the field (keep `text`);
 * false: Escape, cancelTextEdit, the node went away, or it could not start.
 */
export const textEditEndMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('textEditEnd'),
  id: nodeIdSchema,
  text: z.string().max(TEXT_EDIT_MAX_LENGTH),
  committed: z.boolean(),
});

/**
 * Why one pack of `loadPacks` was not loaded. HASH_MISMATCH: its code or CSS
 * is not the pinned file (the code is not run). IMPORT_FAILED: its code threw
 * or is not a module. INVALID_PACK: its pack.json breaks the pack rules, names
 * another id or version, or a file is too large. MISSING_EXPORT: the code
 * lacks a component, provider or theme factory pack.json names.
 */
export const PACK_FAILURE_CODES = [
  'HASH_MISMATCH',
  'IMPORT_FAILED',
  'INVALID_PACK',
  'MISSING_EXPORT',
] as const;
export type PackFailureCode = (typeof PACK_FAILURE_CODES)[number];

export const packFailureSchema = z.strictObject({
  id: z.string().min(1),
  code: z.enum(PACK_FAILURE_CODES),
  message: z.string(),
});
export type PackFailure = z.infer<typeof packFailureSchema>;

/**
 * The answer to one `loadPacks`: the ids now loaded, the ones that failed, and
 * the palette of everything registered (ui-kit first, as in `ready`).
 */
export const packsLoadedMessageSchema = z.strictObject({
  ...runtimeEnvelope,
  type: z.literal('packsLoaded'),
  loaded: z.array(z.string().min(1)),
  failed: z.array(packFailureSchema),
  palette: z.array(paletteEntrySchema),
});

export const runtimeMessageSchema = z.discriminatedUnion('type', [
  readyMessageSchema,
  rectsMessageSchema,
  hitMessageSchema,
  errorMessageSchema,
  needLoadMessageSchema,
  textEditEndMessageSchema,
  packsLoadedMessageSchema,
]);
export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;

// ---------------------------------------------------------------------------

/**
 * A message body without the envelope; `message()` adds `channel` and `v`, and
 * the runtime adds its `nonce`.
 */
type Body<M> = M extends unknown ? Omit<M, 'channel' | 'v' | 'nonce'> : never;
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
