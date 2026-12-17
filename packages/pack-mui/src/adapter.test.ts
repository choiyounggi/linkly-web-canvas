import {
  createRegistry,
  packAdapterProblem,
  packAdapterSchema,
  type ComponentManifest,
  type PackAdapter,
} from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import { MUI_COMPONENT_NAMES, MUI_VERSION, muiAdapter, muiPackData } from './index';

const manifestsOf = (adapter: PackAdapter): ComponentManifest[] =>
  adapter.pack.components.map(({ manifest }) => manifest);

/** A deep copy to break without touching muiAdapter. */
const copy = (): PackAdapter => structuredClone(muiAdapter);

describe('muiAdapter', () => {
  it('passes packAdapterSchema and registers as a pack', () => {
    expect(packAdapterProblem(muiAdapter)).toBeUndefined();
    expect(packAdapterSchema.safeParse(muiAdapter).success).toBe(true);
    const registry = createRegistry();
    expect(() =>
      registry.registerPack({
        ...muiPackData,
        components: muiPackData.components.map(({ manifest }) => ({ component: {}, manifest })),
      }),
    ).not.toThrow();
    expect(registry.packs().map((pack) => pack.id)).toEqual(['mui']);
  });

  it('has the decided ids and versions; muiPackData is the adapter pack', () => {
    expect(muiAdapter.id).toBe('mui');
    expect(muiAdapter.adapterVersion).toBe('0.1.0');
    expect(muiAdapter.pack).toBe(muiPackData);
    expect(muiPackData.id).toBe('mui');
    expect(muiPackData.version).toBe(MUI_VERSION);
    expect(muiAdapter.install['@mui/material']).toBe(muiPackData.version);
    expect(muiPackData.providers).toEqual([
      { importPath: '@mui/material/styles', exportName: 'ThemeProvider', themeProp: 'theme' },
    ]);
    expect(muiPackData.theme?.factory).toEqual({
      importPath: '@mui/material/styles',
      exportName: 'createTheme',
    });
    expect(muiPackData.source).not.toHaveProperty('always');
    expect(muiPackData.source).not.toHaveProperty('globalCss');
  });

  it('installs exactly the devDependency versions, and the pack depends on the same', () => {
    const dev = packageJson.devDependencies as Record<string, string>;
    expect(Object.keys(muiAdapter.install).sort()).toEqual([
      '@emotion/react',
      '@emotion/styled',
      '@mui/material',
    ]);
    for (const [name, version] of Object.entries(muiAdapter.install)) {
      expect(dev[name], name).toBe(version);
    }
    expect(muiPackData.dependencies).toEqual(muiAdapter.install);
  });

  it('maps the 9 theme paths to the decided tokens and types', () => {
    expect(muiPackData.theme?.map).toEqual({
      'palette.primary.main': { token: 'color.primary', type: 'color' },
      'palette.secondary.main': { token: 'color.secondary', type: 'color' },
      'palette.error.main': { token: 'color.danger', type: 'color' },
      'palette.text.primary': { token: 'color.text', type: 'color' },
      'palette.background.default': { token: 'color.background', type: 'color' },
      'palette.background.paper': { token: 'color.surface', type: 'color' },
      'shape.borderRadius': { token: 'radius.md', type: 'number' },
      'typography.fontFamily': { token: 'font.body', type: 'string' },
      'typography.fontSize': { token: 'font.size.base', type: 'number' },
    });
  });

  it.each([
    ['a range in install', (a: PackAdapter) => (a.install['@mui/material'] = '^7.3.11')],
    ['react in install', (a: PackAdapter) => (a.install['react'] = '19.3.1')],
    ['a pack id other than the adapter id', (a: PackAdapter) => (a.pack.id = 'material')],
    [
      'a theme path typo',
      (a: PackAdapter) =>
        (a.pack.theme = { map: { 'palette..main': { token: 'x', type: 'color' } } }),
    ],
  ])('fails packAdapterSchema with %s (error)', (_case, breakIt) => {
    const adapter = copy();
    breakIt(adapter);
    expect(packAdapterProblem(adapter)).toBeDefined();
  });
});

describe('the 10 manifests', () => {
  it('have these names, export names and import paths, in palette order', () => {
    expect(
      manifestsOf(muiAdapter).map((m) => [m.name, m.exportName ?? m.name, m.importPath]),
    ).toEqual([
      ['Button', 'MuiButton', '@/design/mui/MuiButton'],
      ['TextField', 'TextField', '@mui/material'],
      ['Select', 'MuiSelect', '@/design/mui/MuiSelect'],
      ['Checkbox', 'Checkbox', '@mui/material'],
      ['Switch', 'Switch', '@mui/material'],
      ['Card', 'MuiCard', '@/design/mui/MuiCard'],
      ['Table', 'MuiTable', '@/design/mui/MuiTable'],
      ['Dialog', 'MuiDialog', '@/design/mui/MuiDialog'],
      ['Tabs', 'MuiTabs', '@/design/mui/MuiTabs'],
      ['Chip', 'MuiChip', '@/design/mui/MuiChip'],
    ]);
    expect([...MUI_COMPONENT_NAMES]).toEqual(manifestsOf(muiAdapter).map((m) => m.name));
  });

  it('the 3 directly used components default every prop to what MUI itself defaults to', () => {
    // codegen leaves out a prop equal to its default, so a default MUI does not
    // share would make the canvas and the exported app differ. NONE: no default.
    const NONE = '(none)';
    const defaults = Object.fromEntries(
      manifestsOf(muiAdapter)
        .filter((m) => m.importPath === '@mui/material')
        .flatMap((m) =>
          Object.entries(m.props)
            .filter(([, spec]) => spec.type !== 'event')
            .map(([key, spec]) => [
              `${m.name}.${key}`,
              'default' in spec && spec.default !== undefined ? spec.default : NONE,
            ]),
        ),
    );
    expect(defaults).toEqual({
      'TextField.label': NONE,
      'TextField.placeholder': NONE,
      'TextField.variant': 'outlined',
      'TextField.size': 'medium',
      'TextField.disabled': false,
      'Checkbox.checked': NONE,
      'Checkbox.disabled': false,
      'Switch.checked': NONE,
      'Switch.disabled': false,
    });
  });

  it('every enum prop has exactly these options, in this order', () => {
    const options = manifestsOf(muiAdapter).flatMap((m) =>
      Object.entries(m.props).flatMap(([key, spec]) =>
        spec.type === 'enum' ? [[`${m.name}.${key}`, spec.options]] : [],
      ),
    );
    expect(options).toEqual([
      ['Button.variant', ['text', 'outlined', 'contained']],
      ['Button.color', ['primary', 'secondary', 'error']],
      ['Button.size', ['small', 'medium', 'large']],
      ['TextField.variant', ['outlined', 'filled', 'standard']],
      ['TextField.size', ['small', 'medium']],
      ['Chip.color', ['default', 'primary', 'secondary', 'error']],
      ['Chip.variant', ['filled', 'outlined']],
    ]);
  });

  it('all style through className; only Card and Dialog take children', () => {
    for (const m of manifestsOf(muiAdapter)) {
      expect(m.style, m.name).toEqual({ target: 'className' });
      expect(m.canHaveChildren, m.name).toBe(m.name === 'Card' || m.name === 'Dialog');
    }
  });

  it('every enum default is one of its options', () => {
    let enums = 0;
    for (const m of manifestsOf(muiAdapter)) {
      for (const [key, spec] of Object.entries(m.props)) {
        if (spec.type !== 'enum') continue;
        enums += 1;
        expect(spec.options, `${m.name}.${key}`).toContain(spec.default);
      }
    }
    // Button variant/color/size, TextField variant/size, Chip color/variant.
    expect(enums).toBe(7);
  });

  it('data props: label/value lists, Table columns and rows from columns', () => {
    const props = (name: string) =>
      manifestsOf(muiAdapter).find((m) => m.name === name)?.props ?? {};
    const labelValue = {
      type: 'data',
      shape: 'array',
      fields: { label: 'string', value: 'string' },
    };
    expect(props('Select')['options']).toMatchObject(labelValue);
    expect(props('Tabs')['items']).toMatchObject(labelValue);
    expect(props('Table')['columns']).toMatchObject({
      type: 'data',
      shape: 'array',
      fields: { key: 'string', header: 'string' },
    });
    expect(props('Table')['rows']).toMatchObject({
      type: 'data',
      shape: 'array',
      fieldsFrom: 'columns',
    });
    expect(props('Table')['rows']).not.toHaveProperty('fields');
  });

  it('event signatures are the decided ones', () => {
    const signatures = Object.fromEntries(
      manifestsOf(muiAdapter).flatMap((m) =>
        Object.entries(m.props).flatMap(([key, spec]) =>
          spec.type === 'event' ? [[`${m.name}.${key}`, spec.signature]] : [],
        ),
      ),
    );
    const checked = '(event: { target: { checked: boolean } }, checked: boolean) => void';
    expect(signatures).toEqual({
      'Button.onClick': '() => void',
      'TextField.onChange': '(event: { target: { value: string } }) => void',
      'Select.onChange': '(value: string) => void',
      'Checkbox.onChange': checked,
      'Switch.onChange': checked,
      'Tabs.onChange': '(value: string) => void',
      'Chip.onClick': '() => void',
    });
  });

  it('a manifest with no props of a kind is fine: Card has only its children slot (boundary)', () => {
    const card = manifestsOf(muiAdapter).find((m) => m.name === 'Card');
    expect(card?.props).toEqual({ children: { type: 'slot', label: '내용' } });
  });
});
