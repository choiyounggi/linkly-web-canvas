import { describe, expect, it } from 'vitest';
import { globToRegExp, matchesAny } from './glob';

describe('globToRegExp', () => {
  it('matches files at any depth under `**/`, including directly in the folder', () => {
    const pattern = globToRegExp('src/components/**/*.tsx');
    expect(pattern.test('src/components/Button.tsx')).toBe(true);
    expect(pattern.test('src/components/ui/forms/Input.tsx')).toBe(true);
    expect(pattern.test('src/components/Button.ts')).toBe(false);
    expect(pattern.test('src/other/Button.tsx')).toBe(false);
    expect(pattern.test('xsrc/components/Button.tsx')).toBe(false);
  });

  it('keeps `*` and `?` inside one path part, supports {a,b} and a leading ./', () => {
    expect(globToRegExp('src/*.tsx').test('src/a/B.tsx')).toBe(false);
    expect(globToRegExp('src/?.tsx').test('src/A.tsx')).toBe(true);
    expect(globToRegExp('./src/**/*.{ts,tsx}').test('src/x/y.ts')).toBe(true);
    expect(globToRegExp('src/a.b.tsx').test('src/aXb.tsx')).toBe(false);
  });

  it('matches nothing for an unclosed brace, and matchesAny is false for no patterns', () => {
    expect(globToRegExp('src/{a,b.tsx').test('src/a.tsx')).toBe(false);
    expect(globToRegExp('').test('')).toBe(true);
    expect(matchesAny('src/a.tsx', [])).toBe(false);
  });
});
