// Module boundaries from docs/architecture.html ("모듈 구조") and
// docs/implementation-plan.md (M0 T0.2). .dependency-cruiser.cjs builds its
// rules from these tables and tests/dependency-boundaries.test.ts generates a
// fail case for every row, so a row without a working rule turns the test red.

/** Workspace packages each package may import (itself is always allowed). */
const PACKAGE_ALLOWED = {
  ir: [],
  style: ['ir'],
  registry: ['ir', 'style'],
  renderer: ['ir', 'style', 'registry'],
  'canvas-runtime': ['renderer', 'ir', 'style', 'registry', 'ui-kit'],
  codegen: ['ir', 'style', 'registry'],
  importer: ['ir', 'registry'],
  'pack-builder': ['registry'],
  'pack-mui': ['registry'],
  'pack-shadcn': ['registry'],
  'ui-kit': ['registry'],
};
const PACKAGES = Object.keys(PACKAGE_ALLOWED);

/**
 * Workspace packages each app may import. The editor reaches canvas-runtime
 * through `@linkly/canvas-runtime/protocol` only (rule
 * editor-canvas-runtime-protocol-only): the runtime itself runs in the iframe.
 * It reaches ui-kit through `@linkly/ui-kit/data` only (rule
 * editor-ui-kit-data-only): the React components run in the iframe too.
 */
const APP_ALLOWED = {
  editor: ['ir', 'style', 'registry', 'renderer', 'codegen', 'canvas-runtime', 'ui-kit'],
  server: PACKAGES,
};
const APPS = Object.keys(APP_ALLOWED);

/** The one canvas-runtime file the editor may import, and its package subpath. */
const CANVAS_RUNTIME_PROTOCOL = {
  file: 'packages/canvas-runtime/src/protocol.ts',
  specifier: '@linkly/canvas-runtime/protocol',
};

/** The one ui-kit file the editor may import (the pack without React), and its package subpath. */
const UI_KIT_DATA = {
  file: 'packages/ui-kit/src/data.ts',
  specifier: '@linkly/ui-kit/data',
};

module.exports = {
  PACKAGE_ALLOWED,
  PACKAGES,
  APP_ALLOWED,
  APPS,
  CANVAS_RUNTIME_PROTOCOL,
  UI_KIT_DATA,
};
