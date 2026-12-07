import { describe, expect, it } from 'vitest';
import { mergePackageJson, packageJsonSource } from './package-json';

const generated = packageJsonSource({ react: '19.3.1', zod: '4.1.0' });

describe('packageJsonSource', () => {
  it('sorts each dependency section by name and ends with a newline', () => {
    const json = JSON.parse(packageJsonSource({ zod: '1.0.0', axios: '2.0.0' })) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(Object.keys(json.dependencies)).toEqual(['axios', 'zod']);
    expect(Object.keys(json.devDependencies)).toEqual(
      [...Object.keys(json.devDependencies)].sort(),
    );
    expect(packageJsonSource({})).toMatch(/\n}\n$/);
  });
});

describe('mergePackageJson', () => {
  it('adds a missing section at the end and keeps tabs', () => {
    const existing = '{\n\t"name": "x",\n\t"dependencies": {\n\t\t"react": "19.3.1"\n\t}\n}\n';
    const result = mergePackageJson(existing, generated);
    expect(result.kind).toBe('changed');
    const content = result.kind === 'changed' ? result.content : '';
    expect(Object.keys(JSON.parse(content) as object)).toEqual([
      'name',
      'dependencies',
      'devDependencies',
    ]);
    expect(content).toMatch(/^\{\n\t"name": "x",\n\t"dependencies": \{\n\t\t"react"/);
  });

  it('counts a dependency found in devDependencies as present', () => {
    const existing = JSON.stringify({
      dependencies: { zod: '4.1.0' },
      devDependencies: {
        react: '19.3.1',
        '@types/react': '19.3.3',
        '@types/react-dom': '19.3.0',
        '@vitejs/plugin-react': '6.3.0',
        typescript: '^6.0.0',
        vite: '8.4.1',
      },
    });
    const result = mergePackageJson(existing, generated);
    expect(result).toEqual({
      kind: 'unchanged',
      notes: ['typescript: 기존 ^6.0.0 유지(생성기는 6.0.3)'],
    });
  });

  it('inserts before the first larger key even when the existing keys are not sorted', () => {
    const existing = JSON.stringify({ dependencies: { zzz: '1', aaa: '1' } });
    const result = mergePackageJson(existing, packageJsonSource({ mmm: '1' }));
    const deps =
      result.kind === 'changed'
        ? (JSON.parse(result.content) as { dependencies: object }).dependencies
        : {};
    expect(Object.keys(deps)).toEqual(['mmm', 'zzz', 'aaa']);
  });

  it('keeps CRLF line breaks and the byte order mark', () => {
    const existing =
      '\uFEFF{\r\n  "name": "x",\r\n  "dependencies": {\r\n    "axios": "1.0.0"\r\n  }\r\n}\r\n';
    const result = mergePackageJson(existing, generated);
    const content = result.kind === 'changed' ? result.content : '';
    expect(content.startsWith('\uFEFF{\r\n  "name": "x",\r\n')).toBe(true);
    expect(content.split('\r\n').length).toBeGreaterThan(5);
    expect(content.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(content.endsWith('}\r\n')).toBe(true);
  });

  it('writes LF and no byte order mark for an LF file without one', () => {
    const result = mergePackageJson('{\n  "name": "x"\n}\n', generated);
    const content = result.kind === 'changed' ? result.content : '\r';
    expect(content).not.toContain('\r');
    expect(content.startsWith('{')).toBe(true);
  });

  it('reads a file with a byte order mark', () => {
    const result = mergePackageJson('\uFEFF{"name": "x"}', generated);
    expect(result.kind).toBe('changed');
  });

  it.each([
    '',
    'not json',
    '"text"',
    '1',
    '{"devDependencies": {"a": 1}}',
    '{"dependencies": null}',
  ])('calls %j invalid', (existing) => {
    expect(mergePackageJson(existing, generated).kind).toBe('invalid');
  });
});
