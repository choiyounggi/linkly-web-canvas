// The plan's three theme cases (T4.5) with the MUI adapter's ThemeSpec, and
// what MUI's own createTheme (devDependency) makes of the result.
import { buildTheme, RegistryError } from '@linkly/registry';
import { createTheme } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import { muiAdapter } from './index';

/** The IR token type, through registry (pack-mui may not import @linkly/ir). */
type TokenValue = Parameters<typeof buildTheme>[1][string];

const spec = () => {
  const theme = muiAdapter.pack.theme;
  if (theme === undefined) throw new Error('the MUI pack has no theme');
  return theme;
};

const errorOf = (fn: () => unknown): RegistryError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof RegistryError) return error;
    throw error;
  }
  throw new Error('did not throw');
};

const color = (value: string): TokenValue => ({ type: 'color', value });

describe('buildTheme with the MUI theme spec', () => {
  it('color.primary #3366ff → palette.primary.main, also in createTheme (normal)', () => {
    const options = buildTheme(spec(), { 'color.primary': color('#3366ff') });
    expect(options).toEqual({ palette: { primary: { main: '#3366ff' } } });
    expect(createTheme(options).palette.primary.main).toBe('#3366ff');
  });

  it('every token lands where MUI reads it', () => {
    const options = buildTheme(spec(), {
      'color.primary': color('#3366ff'),
      'color.secondary': color('rgb(220, 0, 78)'),
      'color.danger': color('#d32f2f'),
      'color.text': color('#1f2328'),
      'color.background': color('#ffffff'),
      'color.surface': color('hsl(220, 20%, 97%)'),
      'radius.md': { type: 'number', value: 8, unit: 'px' },
      'font.body': { type: 'string', value: 'Inter, sans-serif' },
      'font.size.base': { type: 'number', value: 15, unit: 'px' },
    });
    const theme = createTheme(options);
    expect(theme.palette.secondary.main).toBe('rgb(220, 0, 78)');
    expect(theme.palette.error.main).toBe('#d32f2f');
    expect(theme.palette.text.primary).toBe('#1f2328');
    expect(theme.palette.background.default).toBe('#ffffff');
    expect(theme.palette.background.paper).toBe('hsl(220, 20%, 97%)');
    expect(theme.shape.borderRadius).toBe(8);
    expect(theme.typography.fontFamily).toBe('Inter, sans-serif');
    expect(theme.typography.fontSize).toBe(15);
  });

  /** light, dark and contrastText MUI computes for `main`. */
  const shades = (main: string): string[] => {
    const { light, dark, contrastText } = createTheme({ palette: { primary: { main } } }).palette
      .primary;
    return [light, dark, contrastText];
  };

  // One value per form isThemeColor accepts (registry theme.test.ts has the same table).
  it.each([
    '#36f',
    '#36fa',
    '#3366ff',
    '#3366FF',
    '#3366ff80',
    'rgb(51, 102, 255)',
    'rgb(51,102,255)',
    'rgb(20%, 40%, 100%)',
    'rgba(51 , 102 , 255 , 0.5)',
    'hsl(220, 100%, 60%)',
    'hsla(220.5, 100%, 60%, .5)',
  ])('MUI createTheme computes light, dark and contrastText for %s with no NaN', (value) => {
    expect(buildTheme(spec(), { 'color.primary': color(value) })).toEqual({
      palette: { primary: { main: value } },
    });
    const computed = shades(value);
    expect(computed).toHaveLength(3);
    for (const shade of computed) {
      expect(typeof shade).toBe('string');
      expect(shade).not.toContain('NaN');
    }
  });

  it('the forms isThemeColor refuses break MUI: RGB() throws, the space syntax gives NaN', () => {
    expect(() => shades('RGB(1,2,3)')).toThrow();
    expect(shades('rgb(51 102 255)').join(' ')).toContain('NaN');
    for (const value of ['RGB(1,2,3)', 'rgb(51 102 255)']) {
      expect(errorOf(() => buildTheme(spec(), { 'color.primary': color(value) })).code).toBe(
        'INVALID_THEME_TOKEN',
      );
    }
  });

  it.each(['red', 'var(--x)', 'transparent', ''])(
    'color.primary %j → INVALID_THEME_TOKEN naming the token (error)',
    (value) => {
      const error = errorOf(() => buildTheme(spec(), { 'color.primary': color(value) }));
      expect(error.code).toBe('INVALID_THEME_TOKEN');
      expect(error.message).toContain('color.primary');
      expect(error.message).toContain(JSON.stringify(value));
    },
  );

  it('MUI itself throws on var(--x): the check stops what createTheme cannot take', () => {
    expect(() => createTheme({ palette: { primary: { main: 'var(--x)' } } })).toThrow();
  });

  it('no tokens → {} and createTheme({}) keeps the MUI default primary #1976d2 (boundary)', () => {
    const options = buildTheme(spec(), {});
    expect(options).toEqual({});
    expect(createTheme(options).palette.primary.main).toBe('#1976d2');
  });
});
