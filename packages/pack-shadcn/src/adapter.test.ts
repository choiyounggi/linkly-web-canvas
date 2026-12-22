import {
  createRegistry,
  isExactVersion,
  packAdapterProblem,
  type ComponentManifest,
  type PackAdapter,
} from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import {
  SHADCN_COMPONENT_NAMES,
  SHADCN_PACK_VERSION,
  shadcnAdapter,
  shadcnPackData,
  TAILWIND_VERSION,
} from './index';
import { SHADCN_SOURCES } from './sources.generated';

const manifestsOf = (): ComponentManifest[] =>
  shadcnPackData.components.map(({ manifest }) => manifest);

describe('shadcnAdapter', () => {
  it('passes packAdapterSchema and registers as a pack with the decided ids', () => {
    expect(packAdapterProblem(shadcnAdapter)).toBeUndefined();
    const registry = createRegistry();
    registry.registerPack({
      ...shadcnPackData,
      components: shadcnPackData.components.map(({ manifest }) => ({ component: {}, manifest })),
    });
    expect(registry.packs().map(({ id, version }) => `${id}@${version}`)).toEqual([
      `shadcn@${SHADCN_PACK_VERSION}`,
    ]);
    expect(shadcnAdapter.adapterVersion).toBe('0.1.0');
    expect(shadcnAdapter.tailwind).toEqual({ entry: 'src/styles/shadcn.css' });
  });

  it('installs and depends on exact versions that are the devDependencies too', () => {
    const dev = packageJson.devDependencies as Record<string, string>;
    const all = { ...shadcnAdapter.install, ...shadcnPackData.dependencies };
    expect(Object.keys(all)).toHaveLength(8);
    for (const [name, version] of Object.entries(all)) {
      expect(isExactVersion(version), name).toBe(true);
      expect(dev[name], name).toBe(version);
    }
  });

  it('has one Tailwind version: the CLI for the build, PostCSS for the project', () => {
    const { install, pack } = shadcnAdapter;
    expect(install['tailwindcss']).toBe(TAILWIND_VERSION);
    expect(install['@tailwindcss/cli']).toBe(TAILWIND_VERSION);
    expect(install).not.toHaveProperty(['@tailwindcss/postcss']);
    expect(pack.dependencies['tailwindcss']).toBe(TAILWIND_VERSION);
    expect(pack.dependencies['@tailwindcss/postcss']).toBe(TAILWIND_VERSION);
    expect(pack.dependencies).not.toHaveProperty(['@tailwindcss/cli']);
  });

  it('fills the decided variables, each one a shadcn default in the CSS', () => {
    expect(shadcnPackData.cssVars).toEqual({
      '--primary': { token: 'color.primary', type: 'color' },
      '--secondary': { token: 'color.secondary', type: 'color' },
      '--destructive': { token: 'color.danger', type: 'color' },
      '--foreground': { token: 'color.text', type: 'color' },
      '--background': { token: 'color.background', type: 'color' },
      '--card': { token: 'color.surface', type: 'color' },
      '--popover': { token: 'color.surface', type: 'color' },
      '--radius': { token: 'radius.md', type: 'number' },
    });
    for (const name of Object.keys(shadcnPackData.cssVars ?? {})) {
      expect(SHADCN_SOURCES['src/styles/shadcn.css']).toMatch(new RegExp(`^ +${name}: `, 'm'));
    }
  });

  it.each([
    ['another CLI version', (a: PackAdapter) => (a.install['@tailwindcss/cli'] = '4.3.4')],
    ['an entry that is no source', (a: PackAdapter) => (a.tailwind = { entry: 'src/x.css' })],
    ['a pack id other than the adapter id', (a: PackAdapter) => (a.pack.id = 'ui')],
  ])('fails packAdapterSchema with %s (error)', (_case, breakIt) => {
    const adapter = structuredClone(shadcnAdapter);
    breakIt(adapter);
    expect(packAdapterProblem(adapter)).toBeDefined();
  });
});

describe('the 10 manifests', () => {
  it('have these names, exports and import paths, in the plan order', () => {
    expect(manifestsOf().map((m) => [m.name, m.exportName ?? m.name, m.importPath])).toEqual([
      ['Button', 'Button', '@/components/ui/button'],
      ['Input', 'Input', '@/components/ui/input'],
      ['Select', 'LinklySelect', '@/components/ui/select'],
      ['Checkbox', 'Checkbox', '@/components/ui/checkbox'],
      ['Switch', 'Switch', '@/components/ui/switch'],
      ['Card', 'LinklyCard', '@/components/ui/card'],
      ['Table', 'LinklyTable', '@/components/ui/table'],
      ['Dialog', 'LinklyDialog', '@/components/ui/dialog'],
      ['Tabs', 'LinklyTabs', '@/components/ui/tabs'],
      ['Badge', 'Badge', '@/components/ui/badge'],
    ]);
    expect(manifestsOf().map((m) => m.name)).toEqual([...SHADCN_COMPONENT_NAMES]);
  });

  it('every variant and size option is a key of that component cva table', () => {
    let options = 0;
    for (const m of manifestsOf()) {
      for (const [key, spec] of Object.entries(m.props)) {
        if (spec.type !== 'enum') continue;
        const source = SHADCN_SOURCES[`src/${m.importPath.slice(2)}.tsx`] ?? '';
        const table = new RegExp(`^ {6}${key}: \\{$([\\s\\S]*?)^ {6}\\}`, 'm').exec(source)?.[1];
        for (const option of spec.options) {
          options += 1;
          expect(table, `${m.name}.${key}`).toMatch(new RegExp(`^ {8}${option}:`, 'm'));
        }
        // A node without the prop is drawn with shadcn's own default.
        expect(source).toContain(`${key} = "${spec.default}"`);
      }
    }
    expect(options).toBe(6 + 4 + 6);
  });

  it('only Card and Dialog take children; all style through className', () => {
    for (const m of manifestsOf()) {
      expect(m.style, m.name).toEqual({ target: 'className' });
      expect(m.canHaveChildren, m.name).toBe(m.name === 'Card' || m.name === 'Dialog');
    }
  });

  it('a toggle Radix leaves uncontrolled has no default (boundary)', () => {
    const checked = manifestsOf().flatMap((m) =>
      Object.hasOwn(m.props, 'checked') ? [m.props['checked']] : [],
    );
    expect(checked).toHaveLength(2);
    for (const spec of checked) expect(spec).not.toHaveProperty('default');
  });
});
