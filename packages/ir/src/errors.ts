export const OP_ERROR_CODES = [
  'NODE_NOT_FOUND',
  'PARENT_NOT_FOUND',
  'CYCLE',
  'INDEX_OUT_OF_RANGE',
  'DUPLICATE_ID',
  'ROOT_REMOVAL',
  'TOKEN_NOT_FOUND',
  'TOKEN_IN_USE',
  'INVALID_OP',
  // Responsive layout (M3)
  'INVALID_RESPONSIVE_LAYOUT',
  // Design tokens (M3)
  'INVALID_TOKEN_NAME',
  'TOKEN_NAME_COLLISION',
  'TOKEN_TYPE_IN_USE',
  // Local components (M3)
  'NOT_SIBLINGS',
  'LOCKED',
  'DUPLICATE_NAME',
  'COMPONENT_CYCLE',
  'COMPONENT_IN_USE',
  'UNKNOWN_INSTANCE_PROP',
  'PROP_TARGET_IN_USE',
  // Component variants (M3)
  'UNKNOWN_VARIANT',
  'UNKNOWN_VARIANT_VALUE',
  'TOO_MANY_VARIANT_COMBINATIONS',
  'HAS_VARIANT_STYLES',
  // Data samples (M3)
  'INVALID_SAMPLE',
  // Component packs (M4)
  'INVALID_PACK_REF',
  'PACK_IN_USE',
] as const;

export type OpErrorCode = (typeof OP_ERROR_CODES)[number];

/** Thrown by applyOp when an op cannot be applied; the input document is untouched. */
export class OpError extends Error {
  readonly code: OpErrorCode;

  constructor(code: OpErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'OpError';
    this.code = code;
  }
}
