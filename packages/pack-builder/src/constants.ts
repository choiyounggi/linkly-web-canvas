/** The esbuild the container installs next to the library (published 2026-08-08). */
export const ESBUILD_VERSION = '0.28.2';

/** The image every build runs in: `node:24-slim` pinned to one release (pushed 2026-10-06). */
export const BUILDER_IMAGE = 'node:24.21.0-slim';

/** A build still running after this is killed and fails. */
export const BUILD_TIMEOUT_MS = 5 * 60 * 1000;

/** A version resolution (`npm install --package-lock-only`) still running after this fails. */
export const RESOLVE_TIMEOUT_MS = 2 * 60 * 1000;

/** The container command that turns ranges into exact versions in package-lock.json. */
export const RESOLVE_COMMAND = [
  'npm',
  'install',
  '--package-lock-only',
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
] as const;

/** Container output kept for the log: the last 200 KB. */
export const OUTPUT_LIMIT_BYTES = 200 * 1024;

/** The line build.mjs prints first; output without it failed during `npm install`. */
export const BUNDLE_START_MARKER = 'LINKLY_BUNDLE_START';

/** The container command: install without scripts, then bundle. */
export const BUILD_COMMAND = [
  'sh',
  '-c',
  'npm install --ignore-scripts --no-audit --no-fund && node build.mjs',
] as const;

/**
 * npm packages that must not appear in a bundle's inputs: the packages of the
 * shared modules plus `scheduler`, which react-dom pulls in.
 */
export const EXTRA_FORBIDDEN_PACKAGES = ['scheduler'] as const;
