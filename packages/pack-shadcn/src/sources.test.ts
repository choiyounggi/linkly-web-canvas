import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { shadcnAdapter, shadcnPackData } from './index';
import { SHADCN_SOURCES } from './sources.generated';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string): string => readFileSync(PACKAGE + path, 'utf8');
const MARKER = '// --- Linkly wrapper ---\n';
const css = SHADCN_SOURCES['src/styles/shadcn.css'] ?? '';

/** Packages (not `@/…`) a source imports. */
const packagesOf = (text: string): string[] =>
  [...text.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!).filter((from) => !from.startsWith('@/'));

describe('SHADCN_SOURCES', () => {
  it('is what gen:sources writes from snapshot/, wrappers/ and project/ now', () => {
    const output = execFileSync(process.execPath, ['scripts/gen-sources.mjs', '--check'], {
      cwd: PACKAGE,
      encoding: 'utf8',
    });
    expect(output).toBe('14 sources match\n');
  });

  it('keeps each component file as the CLI gave it, with the wrapper after the marker', () => {
    const wrapped: string[] = [];
    for (const { manifest } of shadcnPackData.components) {
      const name = manifest.importPath.slice('@/components/ui/'.length);
      const [original, wrapper] = (SHADCN_SOURCES[`src/components/ui/${name}.tsx`] ?? '').split(
        MARKER,
      );
      expect(original!.trimEnd(), name).toBe(read(`snapshot/components/ui/${name}.tsx`).trimEnd());
      if (wrapper === undefined) continue;
      wrapped.push(manifest.name);
      expect(wrapper).toBe(read(`wrappers/${name}.tsx`));
      expect(wrapper).not.toMatch(/^import /m);
      expect(wrapper).toContain(`export function ${manifest.exportName}(`);
    }
    expect(wrapped).toEqual(['Select', 'Card', 'Table', 'Dialog', 'Tabs']);
    expect(SHADCN_SOURCES['src/lib/utils.ts']).toBe(read('snapshot/lib/utils.ts'));
  });

  it('imports only packages the pack installs, and the project depends on the same', () => {
    const imported = new Set(Object.values(SHADCN_SOURCES).flatMap(packagesOf));
    imported.delete('react');
    expect([...imported].sort()).toEqual([
      'class-variance-authority',
      'cn',
      'lucide-react',
      'radix-ui',
    ]);
    for (const name of imported) {
      expect(shadcnAdapter.install, name).toHaveProperty([name]);
      expect(shadcnPackData.dependencies, name).toHaveProperty([name]);
    }
  });

  it('copies the three root and shared files always, and has nothing at a wrong path (error)', () => {
    expect(shadcnPackData.source?.always).toEqual([
      'src/lib/utils.ts',
      'components.json',
      'postcss.config.mjs',
    ]);
    expect(shadcnPackData.source?.globalCss).toEqual(['src/styles/shadcn.css']);
    expect(JSON.parse(SHADCN_SOURCES['components.json'] ?? '')).toMatchObject({
      style: 'radix-nova',
      tailwind: { css: 'src/styles/shadcn.css' },
    });
    expect(SHADCN_SOURCES['src/components/ui/nope.tsx']).toBeUndefined();
  });
});

describe('src/styles/shadcn.css', () => {
  it('puts the Tailwind theme and utilities in layers and scans the ui folder only', () => {
    expect(css).toContain('@layer theme, base, components, utilities;');
    expect(css).toContain("@import 'tailwindcss/theme.css' layer(theme);");
    expect(css).toContain("@import 'tailwindcss/utilities.css' layer(utilities) source(none);");
    expect(css.match(/@source .*/g)).toEqual(["@source '../components/ui';"]);
  });

  it('has the default variables and theme mapping of the snapshot, and no Geist font', () => {
    const root = /^:root \{[\s\S]*?^\}/m.exec(read('snapshot/index.css'))![0];
    expect(css).toContain(root);
    expect(css).toContain('--color-primary: var(--primary);');
    expect(css).toContain('@custom-variant dark (&:is(.dark *));');
    expect(css.match(/^@custom-variant data-/gm)).toHaveLength(9);
    expect(css).not.toContain('Geist');
  });

  it('imports no preflight (error)', () => {
    expect(css).not.toMatch(/@import .*(preflight|'tailwindcss'|"tailwindcss")/);
  });
});
