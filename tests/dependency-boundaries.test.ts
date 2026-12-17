import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise, type ICruiseResult, type IModule, type IViolation } from 'dependency-cruiser';
import extractDepcruiseOptions from 'dependency-cruiser/config-utl/extract-depcruise-options';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = join(ROOT, '.dependency-cruiser.cjs');
const FIXTURES = join(ROOT, 'fixtures', 'boundary');

interface Boundaries {
  PACKAGE_ALLOWED: Record<string, string[]>;
  PACKAGES: string[];
  APP_ALLOWED: Record<string, string[]>;
  APPS: string[];
  CANVAS_RUNTIME_PROTOCOL: { file: string; specifier: string };
  UI_KIT_DATA: { file: string; specifier: string };
}
const { PACKAGE_ALLOWED, PACKAGES, APP_ALLOWED, APPS, CANVAS_RUNTIME_PROTOCOL, UI_KIT_DATA } =
  createRequire(import.meta.url)('../module-boundaries.cjs') as Boundaries;

interface CruiseOutcome {
  violations: IViolation[];
  modulesCruised: number;
  dependenciesCruised: number;
  modules: IModule[];
}

async function cruiseAt(baseDir: string, targets: string[]): Promise<CruiseOutcome> {
  const options = await extractDepcruiseOptions(CONFIG);
  const reporterOutput = await cruise(targets, { ...options, baseDir, validate: true });
  const result = reporterOutput.output as ICruiseResult;
  return {
    violations: result.summary.violations,
    modulesCruised: result.summary.totalCruised,
    dependenciesCruised: result.summary.totalDependenciesCruised ?? 0,
    modules: result.modules,
  };
}

function topLevelDirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

const dirOf = (name: string): string => (APPS.includes(name) ? `apps/${name}` : `packages/${name}`);
const entryOf = (name: string): string => `${dirOf(name)}/src/index.ts`;
const WORKSPACE = '@linkly/';
/** `@linkly/x/sub` → `@linkly/x`; an npm name stays as it is. */
const packageOf = (specifier: string): string =>
  specifier.startsWith(WORKSPACE) ? specifier.split('/').slice(0, 2).join('/') : specifier;
/** The editor's one way into a package it may only partly import. */
const SUBPATHS: Record<string, { file: string; specifier: string }> = {
  'canvas-runtime': CANVAS_RUNTIME_PROTOCOL,
  'ui-kit': UI_KIT_DATA,
};
/** How `from` imports workspace member `to`: the editor reaches canvas-runtime through /protocol, ui-kit through /data. */
const specifierOf = (from: string, to: string): string =>
  (from === 'editor' ? SUBPATHS[to]?.specifier : undefined) ?? `${WORKSPACE}${to}`;
/** The file a workspace specifier resolves to. */
const resolvedOf = (specifier: string): string =>
  Object.values(SUBPATHS).find((sub) => sub.specifier === specifier)?.file ??
  entryOf(specifier.slice(WORKSPACE.length));

/**
 * Writes a pnpm-shaped workspace with every package and app: each member has a
 * package.json, a src/index.ts that imports `imports[member]` by bare
 * specifier, a `workspace:*` dependency per `@linkly/x` import, and the
 * node_modules/@linkly/x symlink pnpm would create. canvas-runtime also
 * exports `./protocol` (src/protocol.ts) and ui-kit `./data` (src/data.ts),
 * both importing nothing. Any other
 * specifier gets a stub package in the root node_modules whose entry file is
 * `stubMain`.
 */
function writeWorkspace(
  baseDir: string,
  imports: Record<string, string[]>,
  stubMain = 'index.js',
): void {
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(baseDir, path)), { recursive: true });
    writeFileSync(join(baseDir, path), content);
  };
  for (const name of [...PACKAGES, ...APPS]) {
    const specifiers = imports[name] ?? [];
    const dependencies = Object.fromEntries(
      specifiers.map((s) => [packageOf(s), s.startsWith(WORKSPACE) ? 'workspace:*' : '1.0.0']),
    );
    const isRuntime = name === 'canvas-runtime';
    const isUiKit = name === 'ui-kit';
    write(
      `${dirOf(name)}/package.json`,
      JSON.stringify({
        name: `${WORKSPACE}${name}`,
        type: 'module',
        exports: {
          '.': './src/index.ts',
          ...(isRuntime && { './protocol': './src/protocol.ts' }),
          ...(isUiKit && { './data': './src/data.ts' }),
        },
        dependencies,
      }),
    );
    if (isRuntime) write(CANVAS_RUNTIME_PROTOCOL.file, "export const CHANNEL = 'linkly-canvas';\n");
    if (isUiKit) write(UI_KIT_DATA.file, 'export const DATA = [];\n');
    write(
      entryOf(name),
      [
        // ui-kit may import registry for types only (ui-kit-registry-type-only).
        ...specifiers.map(
          (s, i) =>
            `import ${name === 'ui-kit' && s === `${WORKSPACE}registry` ? 'type ' : ''}dep${i} from '${s}';`,
        ),
        `export const PACKAGE_NAME = '${WORKSPACE}${name}';`,
        `export const DEPS = [${specifiers.map((_, i) => `dep${i}`).join(', ')}];`,
        '',
      ].join('\n'),
    );
    for (const s of specifiers) {
      if (s.startsWith(WORKSPACE)) {
        const pkg = packageOf(s);
        const link = join(baseDir, dirOf(name), 'node_modules', pkg);
        if (existsSync(link)) continue;
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(
          relative(dirname(link), join(baseDir, dirOf(pkg.slice(WORKSPACE.length)))),
          link,
        );
      } else {
        write(`node_modules/${s}/package.json`, JSON.stringify({ name: s, main: stubMain }));
        write(`node_modules/${s}/${stubMain}`, 'module.exports = {};\n');
      }
    }
  }
}

/** Each fail fixture and the rule that must catch it. */
const FAIL_CASES: Record<string, string> = {
  'ir-imports-renderer': 'ir-allowed-deps',
  'editor-imports-importer': 'editor-allowed-deps',
  'app-imports-app': 'no-cross-app-import',
  'package-imports-app': 'no-package-imports-app',
  circular: 'no-circular',
  'ir-imports-node-builtin': 'ir-external-only-zod',
  'ui-kit-registry-runtime-import': 'ui-kit-registry-type-only',
  'ui-kit-component-imports-sibling': 'ui-kit-components-standalone',
  'ui-kit-component-imports-workspace': 'ui-kit-components-standalone',
  'ui-kit-registry-value-reexport': 'ui-kit-registry-type-only',
  'ui-kit-component-dynamic-import': 'ui-kit-components-standalone',
  'editor-imports-canvas-runtime-root': 'editor-canvas-runtime-protocol-only',
  'canvas-runtime-protocol-imports-renderer': 'canvas-runtime-protocol-only-zod-and-ir',
};

/**
 * One generated fail case per row of PACKAGE_ALLOWED / APP_ALLOWED: the member
 * imports every workspace package it may not use (and every other app), each
 * paired with the rule that must report it.
 */
const ROW_CASES: { from: string; forbidden: [target: string, rule: string][] }[] = [
  ...PACKAGES.map((from) => ({
    from,
    forbidden: PACKAGES.filter((t) => t !== from && !(PACKAGE_ALLOWED[from] ?? []).includes(t)).map(
      (t): [string, string] => [t, `${from}-allowed-deps`],
    ),
  })),
  ...APPS.map((from) => ({
    from,
    forbidden: [
      ...PACKAGES.filter((t) => !(APP_ALLOWED[from] ?? []).includes(t)).map(
        (t): [string, string] => [t, `${from}-allowed-deps`],
      ),
      ...APPS.filter((t) => t !== from).map((t): [string, string] => [t, 'no-cross-app-import']),
    ],
  })),
];

describe('dependency boundaries', () => {
  it('has an expectation for every fail fixture on disk', () => {
    expect(topLevelDirs(join(FIXTURES, 'fail')).sort()).toEqual(Object.keys(FAIL_CASES).sort());
  });

  it.each(Object.entries(FAIL_CASES))(
    'fail fixture "%s" is reported by rule %s',
    async (fixture, rule) => {
      const baseDir = join(FIXTURES, 'fail', fixture);
      const { violations, modulesCruised } = await cruiseAt(baseDir, topLevelDirs(baseDir));
      expect(modulesCruised).toBeGreaterThan(0);
      expect(violations.length).toBeGreaterThanOrEqual(1);
      expect(violations.map((v) => v.rule.name)).toContain(rule);
    },
  );

  it('pass fixture (every allowed edge, incl. intra-package) has 0 violations', async () => {
    const baseDir = join(FIXTURES, 'pass');
    const { violations, modulesCruised } = await cruiseAt(baseDir, ['packages', 'apps']);
    // 11 workspace entries + packages/ir/src/node.ts + packages/canvas-runtime/src/protocol.ts:
    // proves the cruise selected the tree.
    expect(modulesCruised).toBe(13);
    expect(violations).toEqual([]);
  });

  it('real packages/ and apps/ trees have 0 violations and cruise the style → ir edge', async () => {
    const { violations, modulesCruised, modules } = await cruiseAt(ROOT, ['packages', 'apps']);
    expect(modulesCruised).toBeGreaterThan(20);
    expect(violations).toEqual([]);
    const style = modules.find((m) => m.source === 'packages/style/src/index.ts');
    expect(style?.dependencies.map((d) => [d.module, d.resolved])).toContainEqual([
      '@linkly/ir',
      'packages/ir/src/index.ts',
    ]);
  });

  it.each([
    [
      'ui-kit-registry-runtime-import',
      'ui-kit-registry-type-only',
      'packages/ui-kit/src/manifests.ts',
      'packages/registry/src/index.ts',
    ],
    [
      'ui-kit-component-imports-sibling',
      'ui-kit-components-standalone',
      'packages/ui-kit/src/components/Card.ts',
      'packages/ui-kit/src/components/Button.ts',
    ],
    [
      // Type-only, so ui-kit-registry-type-only stays quiet; the standalone rule still fires.
      'ui-kit-component-imports-workspace',
      'ui-kit-components-standalone',
      'packages/ui-kit/src/components/Button.ts',
      'packages/registry/src/index.ts',
    ],
    [
      // `export { x } from` loads registry at runtime just like a value import.
      'ui-kit-registry-value-reexport',
      'ui-kit-registry-type-only',
      'packages/ui-kit/src/index.ts',
      'packages/registry/src/index.ts',
    ],
    [
      'ui-kit-component-dynamic-import',
      'ui-kit-components-standalone',
      'packages/ui-kit/src/components/Card.ts',
      'packages/ui-kit/src/components/Button.ts',
    ],
    [
      'editor-imports-canvas-runtime-root',
      'editor-canvas-runtime-protocol-only',
      'apps/editor/src/main.ts',
      'packages/canvas-runtime/src/index.ts',
    ],
    [
      // renderer is an allowed dependency of canvas-runtime, just not of protocol.ts.
      'canvas-runtime-protocol-imports-renderer',
      'canvas-runtime-protocol-only-zod-and-ir',
      'packages/canvas-runtime/src/protocol.ts',
      'packages/renderer/src/index.ts',
    ],
  ])('fail fixture "%s" reports only %s, on %s → %s', async (fixture, rule, from, to) => {
    const baseDir = join(FIXTURES, 'fail', fixture);
    const { violations } = await cruiseAt(baseDir, topLevelDirs(baseDir));
    expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([[rule, from, to]]);
  });

  it('pass-ui-kit fixture (type-only registry import, test files importing anything) has 0 violations', async () => {
    const baseDir = join(FIXTURES, 'pass-ui-kit');
    const { violations, modulesCruised, modules } = await cruiseAt(baseDir, ['packages']);
    // registry + manifests(.test) + Button(.test): proves the cruise selected the tree.
    expect(modulesCruised).toBe(5);
    expect(violations).toEqual([]);
    const manifests = modules.find((m) => m.source === 'packages/ui-kit/src/manifests.ts');
    expect(manifests?.dependencies.map((d) => d.dependencyTypes)).toEqual([
      expect.arrayContaining(['type-only']),
    ]);
  });

  it('rejects a config file that does not exist', async () => {
    await expect(
      extractDepcruiseOptions(join(ROOT, 'missing.dependency-cruiser.cjs')),
    ).rejects.toThrow();
  });
});

describe('dependency boundaries on generated pnpm workspaces (@linkly/x + workspace:*)', () => {
  let scratch = '';
  let counter = 0;
  const workspace = (imports: Record<string, string[]>, stubMain?: string): string => {
    const baseDir = join(scratch, String(counter++));
    writeWorkspace(baseDir, imports, stubMain);
    return baseDir;
  };

  beforeAll(() => {
    mkdirSync(join(ROOT, 'fixtures', 'out'), { recursive: true });
    scratch = mkdtempSync(join(ROOT, 'fixtures', 'out', 'boundary-'));
  });

  afterAll(() => {
    if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
  });

  it('generates a fail case for every table row, none of them empty', () => {
    expect(ROW_CASES.map((c) => c.from)).toEqual([...PACKAGES, ...APPS]);
    expect(ROW_CASES.length).toBe(12);
    for (const { forbidden } of ROW_CASES) expect(forbidden.length).toBeGreaterThan(0);
  });

  it('every allowed edge resolves to packages/<x>/src and has 0 violations', async () => {
    const allowed = { ...PACKAGE_ALLOWED, ...APP_ALLOWED };
    const imports = Object.fromEntries(
      Object.entries(allowed).map(([from, to]) => [from, to.map((t) => specifierOf(from, t))]),
    );
    const { violations, modules } = await cruiseAt(workspace(imports), ['packages', 'apps']);
    expect(violations).toEqual([]);

    const edges = modules.flatMap((m) =>
      m.dependencies.map((d) => [m.source, d.module, d.resolved, d.couldNotResolve]),
    );
    const expected = Object.entries(allowed).flatMap(([from, to]) =>
      to.map((t) => [entryOf(from), specifierOf(from, t), resolvedOf(specifierOf(from, t)), false]),
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(expected).toContainEqual([
      entryOf('editor'),
      '@linkly/canvas-runtime/protocol',
      'packages/canvas-runtime/src/protocol.ts',
      false,
    ]);
    expect(edges.sort()).toEqual(expected.sort());
  });

  it('the editor importing @linkly/canvas-runtime itself is reported by editor-canvas-runtime-protocol-only', async () => {
    const { violations } = await cruiseAt(workspace({ editor: ['@linkly/canvas-runtime'] }), [
      'packages',
      'apps',
    ]);
    expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
      ['editor-canvas-runtime-protocol-only', entryOf('editor'), entryOf('canvas-runtime')],
    ]);
  });

  it('the editor importing @linkly/ui-kit itself is reported by editor-ui-kit-data-only', async () => {
    const { violations } = await cruiseAt(workspace({ editor: ['@linkly/ui-kit'] }), [
      'packages',
      'apps',
    ]);
    expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
      ['editor-ui-kit-data-only', entryOf('editor'), entryOf('ui-kit')],
    ]);
  });

  /** Adds packages/ui-kit/src/<file> per entry, with a stub react package. */
  const uiKitTree = (files: Record<string, string>): string => {
    const baseDir = workspace({
      editor: [UI_KIT_DATA.specifier],
      'ui-kit': ['@linkly/registry'],
    });
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(dirname(join(baseDir, 'packages/ui-kit/src', file)), { recursive: true });
      writeFileSync(join(baseDir, 'packages/ui-kit/src', file), source);
    }
    mkdirSync(join(baseDir, 'node_modules', 'react'), { recursive: true });
    writeFileSync(join(baseDir, 'node_modules/react/package.json'), '{"name":"react"}');
    writeFileSync(join(baseDir, 'node_modules/react/index.js'), 'module.exports = {};\n');
    return baseDir;
  };
  const COMPONENT = "import { useId } from 'react';\nexport const Button = useId;\n";

  it('ui-kit data.ts importing manifests (type-only registry) is allowed', async () => {
    const baseDir = uiKitTree({
      'data.ts': "import { manifests } from './manifests';\nexport const DATA = manifests;\n",
      'manifests.ts': "import type R from '@linkly/registry';\nexport const manifests: R[] = [];\n",
    });
    const { violations, modules } = await cruiseAt(baseDir, ['packages', 'apps']);
    expect(violations).toEqual([]);
    const data = modules.find((m) => m.source === UI_KIT_DATA.file);
    expect(data?.dependencies.map((d) => d.resolved)).toEqual(['packages/ui-kit/src/manifests.ts']);
  });

  it.each([
    [
      'a component',
      { 'data.ts': "import { Button } from './components/Button';\nexport const D = Button;\n" },
      'packages/ui-kit/src/components/Button.ts',
    ],
    [
      'react',
      { 'data.ts': "import { useId } from 'react';\nexport const D = useId;\n" },
      'node_modules/react/index.js',
    ],
    [
      'a component through another file',
      {
        'data.ts': "import { M } from './manifests';\nexport const D = M;\n",
        'manifests.ts': "import { Button } from './components/Button';\nexport const M = Button;\n",
      },
      'packages/ui-kit/src/components/Button.ts',
    ],
  ])(
    'ui-kit data.ts reaching %s is reported by ui-kit-data-no-components',
    async (_label, files, to) => {
      const baseDir = uiKitTree({ ...files, 'components/Button.ts': COMPONENT });
      const { violations } = await cruiseAt(baseDir, ['packages', 'apps']);
      expect(violations.map((v) => [v.rule.name, v.from, v.to])).toContainEqual([
        'ui-kit-data-no-components',
        UI_KIT_DATA.file,
        to,
      ]);
      expect(violations.every((v) => v.rule.name === 'ui-kit-data-no-components')).toBe(true);
    },
  );

  it.each(ROW_CASES.map((c) => [c.from, c.forbidden.length, c] as const))(
    '%s importing its %i forbidden @linkly/* targets is reported per edge',
    async (from, _count, { forbidden }) => {
      const imports = { [from]: forbidden.map(([t]) => `${WORKSPACE}${t}`) };
      const { violations } = await cruiseAt(workspace(imports), ['packages', 'apps']);
      const reported = violations.map((v) => [v.rule.name, v.from, v.to]).sort();
      const expected = forbidden.map(([t, rule]) => [rule, entryOf(from), entryOf(t)]).sort();
      expect(reported).toEqual(expected);
    },
  );

  // `dist/index.js` guards the exclude option: an npm entry inside dist/ must
  // stay in the graph just like a top-level index.js.
  const STUB_MAINS = ['index.js', 'dist/index.js'];

  it.each(STUB_MAINS)('ir may import zod (npm entry %s)', async (stubMain) => {
    const baseDir = workspace({ ir: ['zod'] }, stubMain);
    const { violations, modules } = await cruiseAt(baseDir, ['packages']);
    expect(violations).toEqual([]);
    const ir = modules.find((m) => m.source === entryOf('ir'));
    expect(ir?.dependencies.map((d) => d.resolved)).toEqual([`node_modules/zod/${stubMain}`]);
  });

  /** Adds packages/ir/src/<file> importing `specifiers`, each with a stub npm package. */
  const addIrFile = (baseDir: string, file: string, specifiers: string[]): string => {
    const source = `packages/ir/src/${file}`;
    writeFileSync(
      join(baseDir, source),
      specifiers
        .map((s, i) => `import dep${i} from '${s}';\nexport const D${i} = dep${i};\n`)
        .join(''),
    );
    for (const s of specifiers.filter((x) => !x.startsWith('node:'))) {
      mkdirSync(join(baseDir, 'node_modules', s), { recursive: true });
      writeFileSync(join(baseDir, 'node_modules', s, 'package.json'), JSON.stringify({ name: s }));
      writeFileSync(join(baseDir, 'node_modules', s, 'index.js'), 'module.exports = {};\n');
    }
    return source;
  };

  it('ir test files may import zod, vitest and fast-check', async () => {
    const baseDir = workspace({});
    const source = addIrFile(baseDir, 'ops.test.ts', ['zod', 'vitest', 'fast-check']);
    const { violations, modules } = await cruiseAt(baseDir, ['packages']);
    expect(violations).toEqual([]);
    const test = modules.find((m) => m.source === source);
    expect(test?.dependencies.map((d) => d.resolved).sort()).toEqual([
      'node_modules/fast-check/index.js',
      'node_modules/vitest/index.js',
      'node_modules/zod/index.js',
    ]);
  });

  it.each(['fast-check', 'vitest'])(
    'an ir non-test file importing %s is reported by ir-external-only-zod',
    async (tool) => {
      const baseDir = workspace({});
      const source = addIrFile(baseDir, 'arbitraries.ts', [tool]);
      const { violations } = await cruiseAt(baseDir, ['packages']);
      expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
        ['ir-external-only-zod', source, `node_modules/${tool}/index.js`],
      ]);
    },
  );

  it.each([
    ['lodash', 'node_modules/lodash/index.js'],
    ['node:path', 'path'],
  ])(
    'an ir test file importing %s is reported by ir-tests-external-only-tooling',
    async (spec, to) => {
      const baseDir = workspace({});
      const source = addIrFile(baseDir, 'ops.test.ts', [spec]);
      const { violations } = await cruiseAt(baseDir, ['packages']);
      expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
        ['ir-tests-external-only-tooling', source, to],
      ]);
    },
  );

  it('a file named like a test but not ending in .test.ts gets the non-test rule', async () => {
    const baseDir = workspace({});
    const source = addIrFile(baseDir, 'ops.test.helpers.ts', ['fast-check']);
    const { violations } = await cruiseAt(baseDir, ['packages']);
    expect(violations.map((v) => [v.rule.name, v.from])).toEqual([
      ['ir-external-only-zod', source],
    ]);
  });

  it.each(STUB_MAINS)(
    'ir importing lodash (npm entry %s) is reported by ir-external-only-zod',
    async (stubMain) => {
      const baseDir = workspace({ ir: ['lodash'] }, stubMain);
      const { violations } = await cruiseAt(baseDir, ['packages']);
      expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
        ['ir-external-only-zod', entryOf('ir'), `node_modules/lodash/${stubMain}`],
      ]);
    },
  );

  /** Adds packages/ui-kit/src/<file> with `source`, plus a stub npm package per name in `npm`. */
  const addUiKitFile = (
    baseDir: string,
    file: string,
    source: string,
    npm: string[] = [],
  ): string => {
    const path = `packages/ui-kit/src/${file}`;
    mkdirSync(dirname(join(baseDir, path)), { recursive: true });
    writeFileSync(join(baseDir, path), source);
    for (const name of npm) {
      mkdirSync(join(baseDir, 'node_modules', name), { recursive: true });
      writeFileSync(join(baseDir, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
      writeFileSync(join(baseDir, 'node_modules', name, 'index.js'), 'module.exports = {};\n');
      writeFileSync(
        join(baseDir, 'node_modules', name, 'jsx-runtime.js'),
        'module.exports = {};\n',
      );
    }
    return path;
  };

  it('ui-kit importing @linkly/registry by value (not import type) is reported', async () => {
    const baseDir = workspace({ 'ui-kit': ['@linkly/registry'] });
    addUiKitFile(
      baseDir,
      'index.ts',
      "import { x } from '@linkly/registry';\nexport const Y = x;\n",
    );
    const { violations } = await cruiseAt(baseDir, ['packages']);
    expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
      ['ui-kit-registry-type-only', entryOf('ui-kit'), entryOf('registry')],
    ]);
  });

  it('a ui-kit test file may import @linkly/registry by value', async () => {
    const baseDir = workspace({ 'ui-kit': ['@linkly/registry'] });
    const source = addUiKitFile(
      baseDir,
      'pack.test.ts',
      "import { createRegistry } from '@linkly/registry';\nexport const R = createRegistry;\n",
    );
    const { violations, modules } = await cruiseAt(baseDir, ['packages']);
    expect(violations).toEqual([]);
    const test = modules.find((m) => m.source === source);
    expect(test?.dependencies.map((d) => d.resolved)).toEqual([entryOf('registry')]);
  });

  it('a ui-kit component may import react and react/jsx-runtime', async () => {
    const baseDir = workspace({});
    const source = addUiKitFile(
      baseDir,
      'components/Button.tsx',
      "import { useId } from 'react';\nimport { jsx } from 'react/jsx-runtime';\nexport const B = [useId, jsx];\n",
      ['react'],
    );
    const { violations, modules } = await cruiseAt(baseDir, ['packages']);
    expect(violations).toEqual([]);
    const button = modules.find((m) => m.source === source);
    expect(button?.dependencies.map((d) => d.resolved).sort()).toEqual([
      'node_modules/react/index.js',
      'node_modules/react/jsx-runtime.js',
    ]);
  });

  it.each([
    ['react-dom', "import d from 'react-dom';", 'node_modules/react-dom/index.js'],
    ['a node built-in', "import d from 'node:path';", 'path'],
    ['@linkly/registry (type-only)', "import type d from '@linkly/registry';", entryOf('registry')],
  ])(
    'a ui-kit component importing %s is reported by ui-kit-components-standalone',
    async (_label, line, to) => {
      const baseDir = workspace({ 'ui-kit': ['@linkly/registry'] });
      const source = addUiKitFile(
        baseDir,
        'components/Card.tsx',
        `${line}\nexport const C = 1;\n`,
        ['react-dom'],
      );
      const { violations } = await cruiseAt(baseDir, ['packages']);
      expect(violations.map((v) => [v.rule.name, v.from, v.to])).toEqual([
        ['ui-kit-components-standalone', source, to],
      ]);
    },
  );
});
