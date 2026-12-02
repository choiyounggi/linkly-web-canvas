// Module boundaries from docs/architecture.html ("모듈 구조") and
// docs/implementation-plan.md (M0 T0.2). `pnpm depcheck` checks packages/ and
// apps/; tests/dependency-boundaries.test.ts runs the same rules against the
// fixtures in fixtures/boundary/.

/** Workspace packages each package may import (itself is always allowed). */
const PACKAGE_ALLOWED = {
  ir: [],
  style: ['ir'],
  registry: ['ir'],
  renderer: ['ir', 'style', 'registry'],
  'canvas-runtime': ['renderer', 'ir', 'style', 'registry'],
  codegen: ['ir', 'style', 'registry'],
  importer: ['ir', 'registry'],
  'pack-builder': ['registry'],
  'ui-kit': ['registry'],
};
const PACKAGES = Object.keys(PACKAGE_ALLOWED);

/** Workspace packages each app may import. */
const APP_ALLOWED = {
  editor: ['ir', 'style', 'registry', 'renderer', 'codegen'],
  server: PACKAGES,
};
const APPS = Object.keys(APP_ALLOWED);

const escapeRe = (name) => name.replace(/[-]/g, '\\-');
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
      name: 'ir-external-only-zod',
      severity: 'error',
      comment: 'packages/ir may depend on zod only (tests may use test tooling).',
      from: { path: '^packages/ir/', pathNot: '\\.test\\.tsx?$' },
      to: {
        dependencyTypes: [
          'npm',
          'npm-dev',
          'npm-optional',
          'npm-peer',
          'npm-no-pkg',
          'npm-unknown',
          'core',
        ],
        pathNot: '(^|/)node_modules/zod/',
      },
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
    doNotFollow: { path: '(^|/)node_modules/' },
    exclude: { path: '(^|/)(node_modules|dist|fixtures)/' },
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
