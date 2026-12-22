import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/registry entry', () => {
  it('exports PACKAGE_NAME equal to the package.json name', () => {
    expect(entry.PACKAGE_NAME).toBe('@linkly/registry');
    expect(entry.PACKAGE_NAME).toBe(pkg.name);
  });

  it('returns undefined for an export that does not exist', () => {
    expect((entry as Record<string, unknown>)['doesNotExist']).toBeUndefined();
  });

  it('exports exactly the runtime API of T1.3', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'PACKAGE_NAME',
        'PRIORITY_CATEGORIES',
        'REGISTRY_ERROR_CODES',
        'RegistryError',
        'componentManifestSchema',
        'componentNameSchema',
        'componentPackSchema',
        'createRegistry',
        'defineComponent',
        'propNameSchema',
        'propSpecSchema',
        'themeSpecSchema',
        'buildTheme',
        'isExactVersion',
        // M4 bundle contract (bundle.ts)
        'exportKey',
        'PACK_EXPORTS',
        'PACK_FILES',
        'packAdapterProblem',
        'packAdapterSchema',
        'packFilePath',
        'SHARED_GLOBAL',
        'SHARED_MODULES',
        // T4.4a: the PackSource key rule, for the importer's collectSources
        'isPackSourcePath',
        // T4.8: comparing two versions of a pack
        'CHILDREN_SLOT',
        'diffPackManifests',
        'isEmptyPackDiff',
        'upgradeImpact',
        // T4.9: design tokens as a pack's CSS variables, and the Tailwind major check
        'packCssVars',
        'hasTailwindMajor',
        'tailwindMajorWarning',
      ].sort(),
    );
  });

  it('keeps the skeleton contract: PACKAGE_NAME export, scoped name, source entry', () => {
    expect(entry).toHaveProperty('PACKAGE_NAME', pkg.name);
    expect(pkg.name).toMatch(/^@linkly\/[a-z]+(-[a-z]+)*$/);
    expect(pkg.exports['.']).toBe('./src/index.ts');
  });
});
