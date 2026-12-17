export const REGISTRY_ERROR_CODES = [
  'INVALID_MANIFEST',
  'INVALID_PACK',
  'DUPLICATE_PACK',
  'DUPLICATE_COMPONENT',
  'COMPONENT_NOT_FOUND',
  'INVALID_THEME_TOKEN',
] as const;

export type RegistryErrorCode = (typeof REGISTRY_ERROR_CODES)[number];

/** Thrown by defineComponent and the registry; the registry is unchanged when it is thrown. */
export class RegistryError extends Error {
  readonly code: RegistryErrorCode;

  constructor(code: RegistryErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'RegistryError';
    this.code = code;
  }
}
