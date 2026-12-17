import { describe, expect, it } from 'vitest';
import { muiPackData } from './index';
import { MUI_SOURCES } from './sources.generated';

// Vite's import.meta.glob (vitest runs it); pack-mui compiles without vite/client types.
declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
}

const REGENERATE = 'pnpm --filter @linkly/pack-mui gen:sources';

/** `mui/<Name>.tsx` → the file on disk now, as the generator reads it. */
const onDisk = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(
      import.meta.glob('./mui/*.tsx', { query: '?raw', import: 'default', eager: true }),
    )
      .filter(([path]) => !path.includes('.test.'))
      .map(([path, text]) => [path.slice('./'.length), text]),
  );

describe('MUI_SOURCES', () => {
  it('matches every wrapper file on disk', () => {
    const disk = onDisk();
    expect(Object.keys(disk)).toHaveLength(7);
    expect(Object.keys(MUI_SOURCES), `파일 목록이 낡았습니다. 재생성: ${REGENERATE}`).toEqual(
      Object.keys(disk).sort(),
    );
    for (const [path, text] of Object.entries(disk)) {
      expect(MUI_SOURCES[path], `${path}이(가) 낡았습니다. 재생성: ${REGENERATE}`).toBe(text);
    }
  });

  it('wrappers import nothing but @mui/material', () => {
    for (const [path, text] of Object.entries(MUI_SOURCES)) {
      const from = [...text.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
      expect(from, path).toEqual(['@mui/material']);
    }
  });

  it('has a source src/<p>.tsx for every manifest importPath @/<p>, and nothing else', () => {
    const wrapped = muiPackData.components
      .map(({ manifest }) => manifest.importPath)
      .filter((importPath) => importPath.startsWith('@/'));
    expect(wrapped).toHaveLength(7);
    const paths = wrapped.map((importPath) => `src/${importPath.slice('@/'.length)}.tsx`);
    expect(Object.keys(muiPackData.source?.files ?? {}).sort()).toEqual(paths.sort());
    for (const path of paths) {
      expect(muiPackData.source?.files[path], path).toBe(
        MUI_SOURCES[path.slice('src/design/'.length)],
      );
    }
  });

  it('a missing key reads as undefined (the comparison sees a missing file)', () => {
    expect(MUI_SOURCES['mui/MuiNope.tsx']).toBeUndefined();
    expect(muiPackData.source?.files['src/design/mui/MuiNope.tsx']).toBeUndefined();
  });
});
