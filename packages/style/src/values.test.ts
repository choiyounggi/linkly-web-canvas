import { isValidTokenName, tokenVarName } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { StyleError } from './errors';
import { cssVarName, tokensToCss } from './values';

/** Calls fn and returns the StyleError it throws (fails the test if it does not). */
function styleError(fn: () => unknown): StyleError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StyleError) return error;
    throw error;
  }
  throw new Error('expected a StyleError');
}

describe('StyleError', () => {
  it('carries the code in .code, .name and the message', () => {
    const error = new StyleError('TOKEN_NOT_FOUND', 'token x does not exist');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('StyleError');
    expect(error.code).toBe('TOKEN_NOT_FOUND');
    expect(error.message).toBe('TOKEN_NOT_FOUND: token x does not exist');
  });
});

describe('cssVarName', () => {
  it.each([
    ['color.primary', '--color-primary'],
    ['space.4', '--space-4'],
    ['color.primary-hover', '--color-primary-hover'],
    ['a.b.c', '--a-b-c'],
    ['radius', '--radius'],
  ])('%s → %s', (name, expected) => {
    expect(cssVarName(name)).toBe(expected);
  });

  it.each(['Color.primary', 'color_primary', 'color primary', 'color;x', 'col}or', '--x:1;y', 'ü'])(
    'rejects %j with INVALID_TOKEN_NAME',
    (name) => {
      expect(styleError(() => cssVarName(name)).code).toBe('INVALID_TOKEN_NAME');
    },
  );

  it('rejects the empty name', () => {
    expect(styleError(() => cssVarName('')).code).toBe('INVALID_TOKEN_NAME');
  });

  // One table for both packages: a name the IR ops accept always becomes a CSS variable.
  it.each([
    'color.primary',
    'a',
    'a.b-c',
    'a'.repeat(64),
    'a'.repeat(65),
    '',
    'Color',
    'a..b',
    '-a',
    'a.',
    'a b',
    'a_b',
  ])('accepts %j exactly when the IR isValidTokenName does', (name) => {
    let accepted = true;
    try {
      cssVarName(name);
    } catch (error) {
      expect(error).toBeInstanceOf(StyleError);
      accepted = false;
    }
    expect(accepted).toBe(isValidTokenName(name));
    if (accepted) expect(cssVarName(name)).toBe(tokenVarName(name));
  });
});

describe('tokensToCss', () => {
  it('writes the :root block from the T1.2 table', () => {
    expect(
      tokensToCss({
        'space.4': { type: 'number', value: 16, unit: 'px' },
        'color.primary': { type: 'color', value: '#2563eb' },
      }),
    ).toBe(':root {\n  --color-primary: #2563eb;\n  --space-4: 16px;\n}');
  });

  it('writes px numbers with px, unit none without a unit, strings as is', () => {
    expect(
      tokensToCss({
        'line.tight': { type: 'number', value: 1.5, unit: 'none' },
        'font.body': { type: 'string', value: 'Inter, sans-serif' },
        'space.0': { type: 'number', value: 0, unit: 'px' },
      }),
    ).toBe(
      ':root {\n  --font-body: Inter, sans-serif;\n  --line-tight: 1.5;\n  --space-0: 0px;\n}',
    );
  });

  it('sorts by key regardless of insertion order', () => {
    const a = tokensToCss({
      'b.x': { type: 'color', value: 'red' },
      'a.x': { type: 'color', value: 'blue' },
    });
    const b = tokensToCss({
      'a.x': { type: 'color', value: 'blue' },
      'b.x': { type: 'color', value: 'red' },
    });
    expect(a).toBe(b);
    expect(a.indexOf('--a-x')).toBeLessThan(a.indexOf('--b-x'));
  });

  it('returns an empty string, not an empty :root block, for no tokens', () => {
    expect(tokensToCss({})).toBe('');
  });

  it('rejects an invalid token name', () => {
    expect(styleError(() => tokensToCss({ Bad: { type: 'color', value: 'red' } })).code).toBe(
      'INVALID_TOKEN_NAME',
    );
  });

  it.each([';', '{', '}', '<', '>', '\\', '\n', '\r', '\f', '/*'])(
    'rejects a token value containing %j with INVALID_VALUE',
    (bad) => {
      expect(
        styleError(() => tokensToCss({ 'color.x': { type: 'color', value: `red${bad}` } })).code,
      ).toBe('INVALID_VALUE');
      expect(
        styleError(() => tokensToCss({ 'font.x': { type: 'string', value: `Inter${bad}` } })).code,
      ).toBe('INVALID_VALUE');
    },
  );

  it('rejects two tokens that become the same CSS variable, naming both', () => {
    const error = styleError(() =>
      tokensToCss({
        'a.b': { type: 'color', value: 'red' },
        'a-b': { type: 'color', value: 'blue' },
      }),
    );
    expect(error.code).toBe('TOKEN_NAME_COLLISION');
    expect(error.message).toContain('"a.b"');
    expect(error.message).toContain('"a-b"');
    expect(error.message).toContain('--a-b');
  });

  it('accepts tokens whose CSS variables differ', () => {
    expect(
      tokensToCss({
        'a.b': { type: 'color', value: 'red' },
        'a.c': { type: 'color', value: 'blue' },
      }),
    ).toBe(':root {\n  --a-b: red;\n  --a-c: blue;\n}');
  });

  it('rejects a non-finite number token', () => {
    expect(
      styleError(() => tokensToCss({ 'space.x': { type: 'number', value: NaN, unit: 'px' } })).code,
    ).toBe('INVALID_VALUE');
  });
});
