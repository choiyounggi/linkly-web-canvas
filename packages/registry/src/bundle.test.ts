import { describe, expect, it } from 'vitest';
import {
  exportKey,
  PACK_FILES,
  packAdapterProblem,
  packFilePath,
  SHARED_GLOBAL,
  SHARED_MODULES,
  type PackAdapter,
} from './bundle';
import { manifest } from './test-helpers';

const adapter = (overrides: Partial<PackAdapter> = {}): PackAdapter => ({
  id: 'mui',
  adapterVersion: '0.1.0',
  install: { '@mui/material': '7.3.4', '@emotion/react': '11.14.0' },
  pack: {
    id: 'mui',
    version: '7.3.4',
    dependencies: { '@mui/material': '7.3.4' },
    components: [
      {
        component: null,
        manifest: manifest({ importPath: '@mui/material', exportName: 'Button' }),
      },
    ],
  },
  ...overrides,
});

describe('bundle contract', () => {
  it('keys an import by path and export name', () => {
    expect(exportKey('@mui/material', 'Button')).toBe('@mui/material#Button');
  });

  it('builds the server path of a pack file, encoding a scoped id as one segment', () => {
    expect(packFilePath('@mui/material', '7.3.4', '0.1.0', PACK_FILES.code)).toBe(
      '/packs/%40mui%2Fmaterial/7.3.4/0.1.0/pack.js',
    );
    expect(packFilePath('mui', '1.0.0-beta.1', '0.1.0', PACK_FILES.data)).toBe(
      '/packs/mui/1.0.0-beta.1/0.1.0/pack.json',
    );
  });

  it('shares React and React DOM entry points through one global', () => {
    expect(SHARED_GLOBAL).toBe('__LINKLY_SHARED__');
    expect(SHARED_MODULES).toContain('react');
    expect(SHARED_MODULES).toContain('react/jsx-runtime');
    expect(SHARED_MODULES).toContain('react-dom/client');
  });
});

describe('packAdapterSchema', () => {
  it('accepts an adapter whose pack data matches it', () => {
    expect(packAdapterProblem(adapter())).toBeUndefined();
  });

  it('refuses a pack id that is not the adapter id', () => {
    const bad = adapter();
    bad.pack = { ...bad.pack, id: 'other' };
    expect(packAdapterProblem(bad)).toContain('pack.id: must be mui');
  });

  it('refuses ranges, empty installs and installing a shared module', () => {
    expect(packAdapterProblem(adapter({ adapterVersion: '^0.1.0' }))).toContain(
      'adapterVersion: must be an exact version',
    );
    expect(packAdapterProblem(adapter({ install: { '@mui/material': '~7.3.4' } }))).toContain(
      'must be an exact version',
    );
    expect(packAdapterProblem(adapter({ install: {} }))).toContain(
      'install: must name at least one package',
    );
    expect(packAdapterProblem(adapter({ install: { react: '19.3.1' } }))).toContain(
      'is shared with the canvas',
    );
    // zod reports a bad record key by its path, not by the key schema's message.
    expect(packAdapterProblem(adapter({ install: { 'Not A Name': '1.0.0' } }))).toContain(
      'install.Not A Name',
    );
  });

  it('accepts an empty install when the pack carries its own sources (a project pack without dependencies)', () => {
    const project: PackAdapter = {
      id: 'project',
      adapterVersion: '0.1.0',
      install: {},
      pack: {
        id: 'project',
        version: '1.0.0-r0123456789ab',
        dependencies: {},
        components: [
          {
            component: null,
            manifest: manifest({ importPath: '@/vendor/acme/src/components/Button' }),
          },
        ],
        source: {
          files: { 'src/vendor/acme/src/components/Button.tsx': 'export const Button = 1;\n' },
          always: ['src/vendor/acme/src/components/Button.tsx'],
        },
      },
    };
    expect(packAdapterProblem(project)).toBeUndefined();
    // The other rules still hold for such a pack.
    expect(packAdapterProblem({ ...project, install: { react: '19.3.1' } })).toContain(
      'is shared with the canvas',
    );
  });

  it('refuses a pack that carries a component instead of data', () => {
    const bad = adapter();
    bad.pack = {
      ...bad.pack,
      components: [{ component: (() => null) as unknown as null, manifest: manifest() }],
    };
    expect(packAdapterProblem(bad)).toContain('must be null (pack data only)');
  });

  describe('tailwind and cssVars', () => {
    const ENTRY = 'src/styles/ui.css';
    const styled = (
      overrides: Partial<PackAdapter> = {},
      cssVars: PackAdapter['pack']['cssVars'] = {
        '--primary': { token: 'color.primary', type: 'color' },
      },
    ): PackAdapter => {
      const base = adapter({
        install: { tailwindcss: '4.3.5', '@tailwindcss/cli': '4.3.5' },
        tailwind: { entry: ENTRY },
        ...overrides,
      });
      return {
        ...base,
        pack: {
          ...base.pack,
          cssVars: cssVars as NonNullable<typeof cssVars>,
          source: { files: { [ENTRY]: ':root {}\n', 'src/lib/utils.ts': 'export {};\n' } },
        },
      };
    };

    it('accepts an entry in the pack sources, one Tailwind version and valid variables', () => {
      expect(packAdapterProblem(styled())).toBeUndefined();
      expect(packAdapterProblem(styled({}, {}))).toBeUndefined();
    });

    it.each(['src/styles/other.css', 'src/lib/utils.ts', ''])(
      'refuses the entry %j: not a .css source',
      (entry) => {
        expect(packAdapterProblem(styled({ tailwind: { entry } }))).toContain('tailwind.entry: ');
      },
    );

    it('refuses an entry when the pack has no sources at all', () => {
      const bad = styled();
      delete bad.pack.source;
      expect(packAdapterProblem(bad)).toContain('is not a .css file in pack.source.files');
    });

    it.each([
      ['different versions', { tailwindcss: '4.3.5', '@tailwindcss/cli': '4.3.4' }],
      ['no CLI', { tailwindcss: '4.3.5' }],
      ['no tailwindcss', { '@tailwindcss/cli': '4.3.5' }],
      ['neither', { clsx: '2.1.1' }],
    ])('refuses an install with %s', (_case, install) => {
      expect(packAdapterProblem(styled({ install: install as Record<string, string> }))).toContain(
        'install: must name tailwindcss and @tailwindcss/cli at the same version',
      );
    });

    it.each(['primary', '--Primary', '--1', '--', '--a b', '--a;}'])(
      'refuses the variable name %j',
      (name) => {
        const problem = packAdapterProblem(
          styled({}, { [name]: { token: 'color.primary', type: 'color' } }),
        );
        expect(problem).toContain(`pack.cssVars.${name}`);
      },
    );

    it('refuses a bad token name and an unknown type', () => {
      expect(
        packAdapterProblem(styled({}, { '--primary': { token: 'Color Primary', type: 'color' } })),
      ).toContain('must be a design token name');
      expect(
        packAdapterProblem(
          styled({}, { '--primary': { token: 'color.primary', type: 'size' as 'color' } }),
        ),
      ).toContain('pack.cssVars.--primary.type');
    });
  });

  it('refuses something that is not an adapter at all', () => {
    expect(packAdapterProblem(null)).toBeDefined();
    expect(packAdapterProblem({})).toContain('id');
  });
});
