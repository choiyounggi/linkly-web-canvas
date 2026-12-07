import { createRegistry, RegistryError } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { UI_KIT_COMPONENT_NAMES, uiKitPackData } from './data';
import { uiKitPack } from './pack';

// Vite's import.meta.glob (vitest runs it); ui-kit compiles without vite/client types.
declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
}

/** `./x.ts` → its text, for every non-test source file of src/ (components included). */
const SOURCES: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }),
  ).filter(([path]) => !path.includes('.test.')),
);

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)'([^']+)'/gm;
/**
 * Double-quoted and template strings: sources.generated.ts holds component
 * files as strings, and their `from 'react'` is text, not an import. Prettier
 * (format:check) writes every real import with single quotes.
 */
const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

/**
 * Every specifier `entry` reaches: its own imports, and those of each
 * relative file it imports (`./x` resolved to `./x.ts` or `./x.tsx` in `files`).
 */
function reachableSpecifiers(entry: string, files: Record<string, string>): string[] {
  const out = new Set<string>();
  const queue = [entry];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = files[file];
    if (text === undefined) throw new Error(`${file} is not a source file`);
    for (const [, specifier] of text.replace(STRING_LITERAL, '""').matchAll(SPECIFIER)) {
      const spec = specifier as string;
      out.add(spec);
      if (!spec.startsWith('./')) continue;
      const base = `./${new URL(spec, `file:///src/${file.slice(2)}`).pathname.slice('/src/'.length)}`;
      const target = [`${base}.ts`, `${base}.tsx`, base].find((path) => path in files);
      if (target !== undefined) queue.push(target);
      else out.add(`unresolved:${spec}`);
    }
  }
  return [...out].sort();
}

const pulled = (specifiers: string[]): string[] =>
  specifiers.filter((s) => /^react(-dom)?(\/|$)/.test(s) || s.startsWith('./components/'));

describe('uiKitPackData', () => {
  it('is uiKitPack without components: same id, version, dependencies, source and manifests', () => {
    expect(uiKitPackData.id).toBe(uiKitPack.id);
    expect(uiKitPackData.version).toBe(uiKitPack.version);
    expect(uiKitPackData.dependencies).toEqual(uiKitPack.dependencies);
    expect(uiKitPackData.source).toEqual(uiKitPack.source);
    expect(uiKitPackData.components.map((c) => c.manifest)).toEqual(
      uiKitPack.components.map((c) => c.manifest),
    );
    expect(uiKitPackData.components.every((c) => c.component === null)).toBe(true);
    expect(uiKitPack.components.every((c) => typeof c.component === 'function')).toBe(true);
  });

  it('lists the 12 components in palette order and is exported as @linkly/ui-kit/data', () => {
    expect(uiKitPackData.components.map((c) => c.manifest.name)).toEqual([
      ...UI_KIT_COMPONENT_NAMES,
    ]);
    expect(UI_KIT_COMPONENT_NAMES).toHaveLength(12);
    expect(pkg.exports['./data']).toBe('./src/data.ts');
  });

  it('registers in a registry, and twice is refused as a duplicate', () => {
    const registry = createRegistry();
    registry.registerPack(uiKitPackData);
    expect(registry.get({ pack: '@linkly/ui-kit', name: 'Button' })?.component).toBeNull();
    expect(() => registry.registerPack(uiKitPackData)).toThrow(RegistryError);
  });

  it('does not reach react or ./components from data.ts', () => {
    const reached = reachableSpecifiers('./data.ts', SOURCES);
    expect(reached).toContain('./manifests');
    expect(reached.filter((s) => s.startsWith('unresolved:'))).toEqual([]);
    expect(pulled(reached)).toEqual([]);
  });

  it('the reachability check is not blind: pack.ts and a file importing react through another are caught', () => {
    expect(pulled(reachableSpecifiers('./pack.ts', SOURCES))).toContain('./components/Button');
    const files = {
      './a.ts': "import { b } from './b';\nexport const a = b;\n",
      './b.ts': "import { useId } from 'react';\nexport const b = useId;\n",
    };
    expect(pulled(reachableSpecifiers('./a.ts', files))).toEqual(['react']);
    // An import written inside a string is text, not an import.
    const quoted = { './q.ts': 'export const q = "import { x } from \'react\';";\n' };
    expect(reachableSpecifiers('./q.ts', quoted)).toEqual([]);
    expect(reachableSpecifiers('./empty.ts', { './empty.ts': '' })).toEqual([]);
    expect(() => reachableSpecifiers('./missing.ts', files)).toThrow('not a source file');
  });
});
