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

  it('refuses something that is not an adapter at all', () => {
    expect(packAdapterProblem(null)).toBeDefined();
    expect(packAdapterProblem({})).toContain('id');
  });
});
