import { describe, expect, it } from 'vitest';
import { hasTailwindMajor, tailwindMajorWarning } from './tailwind';

const PACK = '4.3.5';

describe('hasTailwindMajor', () => {
  it('is true for a range that names its majors, whichever they are', () => {
    expect(['^3.4.0', '4.3.5', '^3.0.0 || ^4.0.0'].map(hasTailwindMajor)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('is false for a tag, an open range (error) and an empty text (boundary)', () => {
    expect(['latest', '>=3', '^3 || x', ''].map(hasTailwindMajor)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('tailwindMajorWarning', () => {
  it('warns when the source is on another major', () => {
    expect(tailwindMajorWarning('^3.4.0', PACK)).toBe(
      '이 소스는 Tailwind 3을 씁니다. shadcn 팩은 Tailwind 4로 따로 컴파일합니다',
    );
  });

  it.each(['3', '3.x', 'v3.4.1', '~3.4', '=3.4.17', '^3.0.0-alpha.1', '^2.0.0 || ^3.0.0'])(
    'warns for %s',
    (range) => {
      expect(tailwindMajorWarning(range, PACK)).toContain('따로 컴파일합니다');
    },
  );

  it.each(['^4.1.0', '4', '4.3.5', '~4.0', '^3.4.0 || ^4.0.0'])(
    'says nothing for %s: the major is the same or allowed',
    (range) => {
      expect(tailwindMajorWarning(range, PACK)).toBeUndefined();
    },
  );

  it.each(['latest', 'workspace:*', '*', '', '>=3', 'npm:tailwindcss@3', 'file:../tw', '^3 || x'])(
    'says nothing for %j: no single major to read (error)',
    (range) => {
      expect(tailwindMajorWarning(range, PACK)).toBeUndefined();
    },
  );

  it('compares whole majors, not first digits (boundary)', () => {
    expect(tailwindMajorWarning('^40.0.0', PACK)).toContain('Tailwind 40을');
    expect(tailwindMajorWarning('^0.7.4', PACK)).toContain('Tailwind 0을');
  });
});
