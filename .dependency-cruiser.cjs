// `pnpm depcheck` checks packages/ and apps/ against the boundaries in
// module-boundaries.cjs; tests/dependency-boundaries.test.ts runs the same
// rules against fixtures/boundary/ and against trees it generates from the
// tables.

const {
  PACKAGE_ALLOWED,
  PACKAGES,
  APP_ALLOWED,
  APPS,
  CANVAS_RUNTIME_PROTOCOL,
  UI_KIT_DATA,
} = require('./module-boundaries.cjs');

const escapeRe = (name) => name.replace(/[-]/g, '\\-');
const escapePath = (path) => path.replace(/[.\-/]/g, '\\$&');
const alt = (names) => names.map(escapeRe).join('|');

// A target is matched both as a resolved path (packages/ir/src/index.ts) and
// as an unresolved bare specifier (@linkly/ir) so an undeclared import is
// still caught by the boundary rule, not only by not-to-unresolvable.
const packageTarget = (names) => `^(packages/(${alt(names)})/|@linkly/(${alt(names)})(/|$))`;
const appTarget = (names) => `^(apps/(${alt(names)})/|@linkly/(${alt(names)})(/|$))`;

const packageRules = PACKAGES.map((name) => ({
  name: `${name}-allowed-deps`,
  severity: 'error',
  comment: `packages/${name} may only import: ${PACKAGE_ALLOWED[name].join(', ') || '(no workspace package)'}`,
  from: { path: `^packages/${escapeRe(name)}/` },
  to: {
    path: packageTarget(PACKAGES),
    pathNot: packageTarget([name, ...PACKAGE_ALLOWED[name]]),
  },
}));

const appRules = APPS.map((name) => ({
  name: `${name}-allowed-deps`,
  severity: 'error',
  comment: `apps/${name} may only import: ${APP_ALLOWED[name].join(', ')}`,
  from: { path: `^apps/${escapeRe(name)}/` },
  to: {
    path: packageTarget(PACKAGES),
    pathNot: packageTarget(APP_ALLOWED[name]),
  },
}));

// Dependency types of anything outside the workspace: npm packages and Node built-ins.
const EXTERNAL = [
  'npm',
  'npm-dev',
  'npm-optional',
  'npm-peer',
  'npm-no-pkg',
  'npm-unknown',
  'core',
];
const IR_TEST_FILE = '\\.test\\.tsx?$';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...packageRules,
    ...appRules,
    {
      name: 'no-package-imports-app',
      severity: 'error',
      comment: 'No package may import from apps/*.',
      from: { path: '^packages/' },
      to: { path: appTarget(APPS) },
    },
    {
      name: 'no-cross-app-import',
      severity: 'error',
      comment: 'An app may not import another app.',
      from: { path: '^apps/([^/]+)/' },
      to: { path: appTarget(APPS), pathNot: '^(apps/$1/|@linkly/$1(/|$))' },
    },
    {
      name: 'editor-canvas-runtime-protocol-only',
      severity: 'error',
      comment:
        'apps/editor may import only @linkly/canvas-runtime/protocol from canvas-runtime: the runtime runs inside the iframe.',
      from: { path: '^apps/editor/' },
      to: {
        path: packageTarget(['canvas-runtime']),
        pathNot: `^(${escapePath(CANVAS_RUNTIME_PROTOCOL.file)}|${escapePath(CANVAS_RUNTIME_PROTOCOL.specifier)})$`,
      },
    },
    {
      name: 'editor-ui-kit-data-only',
      severity: 'error',
      comment:
        'apps/editor may import only @linkly/ui-kit/data from ui-kit: the React components run inside the iframe.',
      from: { path: '^apps/editor/' },
      to: {
        path: packageTarget(['ui-kit']),
        pathNot: `^(${escapePath(UI_KIT_DATA.file)}|${escapePath(UI_KIT_DATA.specifier)})$`,
      },
    },
    {
      name: 'ui-kit-data-no-components',
      severity: 'error',
      comment:
        'packages/ui-kit/src/data.ts is imported by the editor: neither it nor anything it imports may reach react or ui-kit components.',
      from: { path: `^${escapePath(UI_KIT_DATA.file)}$` },
      to: {
        path: '(^|/)node_modules/react(-dom)?/|^packages/ui-kit/src/components/',
        reachable: true,
      },
    },
    {
      name: 'canvas-runtime-protocol-only-zod-and-ir',
      severity: 'error',
      comment:
        'packages/canvas-runtime/src/protocol.ts is shared with the editor: it may import zod and @linkly/ir only.',
      from: { path: `^${escapePath(CANVAS_RUNTIME_PROTOCOL.file)}$` },
      to: { pathNot: '^(packages/ir/|@linkly/ir$)|(^|/)node_modules/zod/' },
    },
    {
      name: 'ir-external-only-zod',
      severity: 'error',
      comment: 'packages/ir may depend on zod only (tests: see ir-tests-external-only-tooling).',
      from: { path: '^packages/ir/', pathNot: IR_TEST_FILE },
      to: { dependencyTypes: EXTERNAL, pathNot: '(^|/)node_modules/zod/' },
    },
    {
      name: 'ir-tests-external-only-tooling',
      severity: 'error',
      comment: 'packages/ir tests may depend on zod, vitest and fast-check only.',
      from: { path: `^packages/ir/.*${IR_TEST_FILE}` },
      to: { dependencyTypes: EXTERNAL, pathNot: '(^|/)node_modules/(zod|vitest|fast-check)/' },
    },
    {
      name: 'ui-kit-registry-type-only',
      severity: 'error',
      comment:
        'packages/ui-kit may import @linkly/registry with `import type` only (tests may import it at runtime).',
      from: { path: '^packages/ui-kit/src/', pathNot: IR_TEST_FILE },
      to: { path: packageTarget(['registry']), dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'ui-kit-components-standalone',
      severity: 'error',
      comment:
        'packages/ui-kit/src/components/* are copied file by file into exported projects: they may import react only.',
      from: { path: '^packages/ui-kit/src/components/', pathNot: IR_TEST_FILE },
      to: { pathNot: '(^|/)node_modules/react/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies are not allowed.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      comment: 'Every import must resolve (declare workspace deps in package.json).',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    // node_modules stays in the graph (not followed) so rules on external
    // packages, such as ir-external-only-zod, see the import at all. The
    // exclude is anchored: an unanchored `dist/` would also drop every npm
    // package whose entry file lives in its own dist/ folder.
    doNotFollow: { path: '(^|/)node_modules/' },
    exclude: { path: '^(fixtures/|packages/pack-shadcn/snapshot/|(packages|apps)/[^/]+/dist/)' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
