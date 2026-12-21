export const PACK_BUILD_ERROR_CODES = [
  'INVALID_ADAPTER',
  'INSTALL_FAILED',
  'BUNDLE_FAILED',
  'SHARED_MODULE_BUNDLED',
  'OUTPUT_MISSING',
  'BUILD_TIMEOUT',
  'RUNNER_FAILED',
  'RESOLVE_FAILED',
] as const;

export type PackBuildErrorCode = (typeof PACK_BUILD_ERROR_CODES)[number];

/** A build that did not produce a pack. `log` is the container output, when there was one. */
export class PackBuildError extends Error {
  readonly code: PackBuildErrorCode;
  readonly log: string;

  constructor(code: PackBuildErrorCode, message: string, log = '') {
    super(message);
    this.name = 'PackBuildError';
    this.code = code;
    this.log = log;
  }
}
