import { createRegistry } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { uiKitPack } from './pack';
import { UI_KIT_SOURCES } from './sources.generated';
import { UI_KIT_CSS } from './styles';

// Vite's import.meta.glob (vitest runs it); ui-kit compiles without vite/client types.
declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
}

const REGENERATE = 'pnpm --filter @linkly/ui-kit gen:sources';

/** `components/<Name>.tsx` → the file on disk now, as the generator reads it. */
const onDisk = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(
      import.meta.glob('./components/*.tsx', { query: '?raw', import: 'default', eager: true }),
    )
      .filter(([path]) => !path.includes('.test.'))
      .map(([path, text]) => [path.slice('./'.length), text]),
  );

describe('UI_KIT_SOURCES', () => {
  it('matches every component file on disk', () => {
    const disk = onDisk();
    expect(Object.keys(disk)).toHaveLength(12);
    expect(Object.keys(UI_KIT_SOURCES), `파일 목록이 낡았습니다. 재생성: ${REGENERATE}`).toEqual(
      Object.keys(disk).sort(),
    );
    for (const [path, text] of Object.entries(disk)) {
      expect(UI_KIT_SOURCES[path], `${path}이(가) 낡았습니다. 재생성: ${REGENERATE}`).toBe(text);
    }
  });

  it('keys components by name in code-unit order', () => {
    const keys = Object.keys(UI_KIT_SOURCES);
    expect(keys).toEqual([...keys].sort());
    for (const key of keys) expect(key).toMatch(/^components\/[A-Z][A-Za-z0-9]*\.tsx$/);
  });

  it('has a source src/<p>.tsx for every manifest importPath @/<p> under @/design/', () => {
    for (const { manifest } of uiKitPack.components) {
      expect(manifest.importPath.startsWith('@/design/')).toBe(true);
      const path = `src/${manifest.importPath.slice('@/'.length)}.tsx`;
      expect(uiKitPack.source?.files[path], path).toBeDefined();
    }
  });

  it('gives the pack its sources and ui-kit.css under src/design/ (project-root keys), and registers', () => {
    expect(uiKitPack.source?.files['src/design/ui-kit.css']).toBe(UI_KIT_CSS);
    expect(uiKitPack.source?.globalCss).toEqual(['src/design/ui-kit.css']);
    expect(uiKitPack.source).not.toHaveProperty('always');
    const keys = Object.keys(uiKitPack.source?.files ?? {});
    expect(keys).toHaveLength(13);
    for (const key of keys) expect(key.startsWith('src/design/'), key).toBe(true);
    const registry = createRegistry();
    expect(() => registry.registerPack(uiKitPack)).not.toThrow();
    expect(registry.packs()[0]?.source?.files['src/design/components/Button.tsx']).toBe(
      UI_KIT_SOURCES['components/Button.tsx'],
    );
    expect(registry.packs()[0]?.source?.files['components/Button.tsx']).toBeUndefined();
  });

  it('a missing key reads as undefined (the comparison sees a missing file)', () => {
    expect(UI_KIT_SOURCES['components/Nope.tsx']).toBeUndefined();
  });
});
