export const STYLE_ERROR_CODES = [
  'INVALID_TOKEN_NAME',
  'TOKEN_NAME_COLLISION',
  'TOKEN_NOT_FOUND',
  'BIND_IN_STYLE',
  'INVALID_VALUE',
  'INVALID_CLASS_NAME',
  'NODE_NOT_FOUND',
] as const;

export type StyleErrorCode = (typeof STYLE_ERROR_CODES)[number];

/** Thrown when a style, layout or token cannot be turned into safe CSS. */
export class StyleError extends Error {
  readonly code: StyleErrorCode;

  constructor(code: StyleErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'StyleError';
    this.code = code;
  }
}
