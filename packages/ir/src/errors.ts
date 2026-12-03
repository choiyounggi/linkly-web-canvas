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
