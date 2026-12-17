import type { TokenValue } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { RegistryError } from './errors';
import { createRegistry } from './registry';
import { componentPackSchema, formatIssues, themeSpecSchema } from './schema';
import { pack } from './test-helpers';
import { buildTheme, fillTheme, isThemeColor } from './theme';
import { isExactVersion } from './index';
import type { ComponentPack, ProviderSpec, ThemeSpec } from './types';

const MUI_THEME: ThemeSpec = {
  factory: { importPath: '@mui/material/styles', exportName: 'createTheme' },
  map: {
    'palette.primary.main': { token: 'color.primary', type: 'color' },
    'shape.borderRadius': { token: 'radius.md', type: 'number' },
    'typography.fontFamily': { token: 'font.body', type: 'string' },
  },
};

const TOKENS: Record<string, TokenValue> = {
  'color.primary': { type: 'color', value: '#3366ff' },
  'radius.md': { type: 'number', value: 8, unit: 'px' },
  'font.body': { type: 'string', value: 'Inter, sans-serif' },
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

/** The issues componentPackSchema reports for `input`, or '' when it passes. */
const packIssues = (input: unknown): string => {
  const parsed = componentPackSchema.safeParse(input);
  return parsed.success ? '' : formatIssues(parsed.error);
};

const themeIssues = (input: unknown): string => {
  const parsed = themeSpecSchema.safeParse(input);
  return parsed.success ? '' : formatIssues(parsed.error);
};

describe('buildTheme', () => {
  it('puts color.primary at palette.primary.main (T4.5 normal case)', () => {
    expect(buildTheme(MUI_THEME, TOKENS)).toEqual({
      palette: { primary: { main: '#3366ff' } },
      shape: { borderRadius: 8 },
      typography: { fontFamily: 'Inter, sans-serif' },
    });
  });

  it('gives a number token as a bare number whatever its unit', () => {
    const spec: ThemeSpec = { map: { spacing: { token: 'space.unit', type: 'number' } } };
    expect(buildTheme(spec, { 'space.unit': { type: 'number', value: 4, unit: 'none' } })).toEqual({
      spacing: 4,
    });
    expect(buildTheme(spec, { 'space.unit': { type: 'number', value: 0, unit: 'px' } })).toEqual({
      spacing: 0,
    });
  });

  it('leaves out the paths whose token does not exist', () => {
    const some = Object.fromEntries(
      Object.entries(TOKENS).filter(([name]) => name !== 'radius.md'),
    );
    expect(buildTheme(MUI_THEME, some)).toEqual({
      palette: { primary: { main: '#3366ff' } },
      typography: { fontFamily: 'Inter, sans-serif' },
    });
  });

  it('gives {} for no tokens and for an empty map (T4.5 boundary case)', () => {
    expect(buildTheme(MUI_THEME, {})).toEqual({});
    expect(buildTheme({ map: {} }, TOKENS)).toEqual({});
  });

  it('throws INVALID_THEME_TOKEN for a number token in a color field (T4.5 error case)', () => {
    const error = errorOf(() =>
      buildTheme(MUI_THEME, {
        ...TOKENS,
        'color.primary': { type: 'number', value: 1, unit: 'none' },
      }),
    );
    expect(error.code).toBe('INVALID_THEME_TOKEN');
    expect(error.message).toContain('palette.primary.main');
    expect(error.message).toContain('color.primary');
  });

  it('throws INVALID_THEME_TOKEN for a color token in a string field', () => {
    const tokens = { ...TOKENS, 'font.body': { type: 'color', value: '#000' } as TokenValue };
    expect(errorOf(() => buildTheme(MUI_THEME, tokens)).code).toBe('INVALID_THEME_TOKEN');
  });

  it.each([
    ['#rgb', '#36f'],
    ['#rgba', '#36fa'],
    ['#rrggbb', '#3366FF'],
    ['#rrggbbaa', '#3366ff80'],
    ['#RRGGBB in uppercase', '#ABCDEF'],
    ['rgb()', 'rgb(51, 102, 255)'],
    ['rgb() without spaces', 'rgb(51,102,255)'],
    ['rgb() with percentages', 'rgb(20%, 40%, 100%)'],
    ['rgba()', 'rgba(51 , 102 , 255 , 0.5)'],
    ['hsl()', 'hsl(220, 100%, 60%)'],
    ['hsla()', 'hsla(220.5, 100%, 60%, .5)'],
  ])('accepts a %s color token value', (_form, color) => {
    expect(isThemeColor(color)).toBe(true);
    expect(
      buildTheme(MUI_THEME, { ...TOKENS, 'color.primary': { type: 'color', value: color } }),
    ).toMatchObject({ palette: { primary: { main: color } } });
  });

  it.each([
    ['a color name', 'red'],
    ['a CSS variable', 'var(--x)'],
    ['transparent', 'transparent'],
    ['the empty string', ''],
    ['a 5-digit hex', '#12345'],
    ['rgb() with nothing inside', 'rgb()'],
    ['rgb() with a nested call', 'rgb(var(--r), 0, 0)'],
    ['hsl() with deg', 'hsl(220deg, 100%, 60%)'],
    ['an uppercase function name (MUI compares lowercase)', 'RGB(1,2,3)'],
    ['a mixed-case function name', 'Hsl(1,2%,3%)'],
    ['the space syntax (MUI splits on commas)', 'rgb(51 102 255)'],
    ['the slash alpha syntax', 'rgba(51 102 255 / 0.5)'],
    ['2 values', 'rgb(1,2)'],
    ['5 values', 'rgb(1,2,3,4,5)'],
    ['a space inside the parentheses edge', 'rgb( 1,2,3)'],
    ['a negative value', 'rgb(-1,2,3)'],
  ])(
    'throws INVALID_THEME_TOKEN naming the token and value for %s (T4.5 error case)',
    (_case, color) => {
      expect(isThemeColor(color)).toBe(false);
      const error = errorOf(() =>
        buildTheme(MUI_THEME, { ...TOKENS, 'color.primary': { type: 'color', value: color } }),
      );
      expect(error.code).toBe('INVALID_THEME_TOKEN');
      expect(error.message).toContain('color.primary');
      expect(error.message).toContain(JSON.stringify(color));
    },
  );

  it('does not check the value of a color token no path uses', () => {
    const tokens: Record<string, TokenValue> = {
      ...TOKENS,
      'color.unused': { type: 'color', value: 'var(--x)' },
    };
    expect(buildTheme(MUI_THEME, tokens)).toEqual(buildTheme(MUI_THEME, TOKENS));
  });

  it('throws INVALID_PACK for a spec that breaks the rules instead of building a broken object', () => {
    const spec = {
      map: {
        a: { token: 'x', type: 'string' },
        'a.b': { token: 'y', type: 'string' },
      },
    } as ThemeSpec;
    const tokens: Record<string, TokenValue> = {
      x: { type: 'string', value: '1' },
      y: { type: 'string', value: '2' },
    };
    expect(errorOf(() => buildTheme(spec, tokens)).code).toBe('INVALID_PACK');
  });

  it('refuses an Object.prototype member as a path step through the schema (INVALID_PACK)', () => {
    const spec = { map: { 'toString.x': { token: 'x', type: 'string' } } } as ThemeSpec;
    expect(errorOf(() => buildTheme(spec, { x: { type: 'string', value: '1' } })).code).toBe(
      'INVALID_PACK',
    );
  });
});

/** Each Object.prototype member with the own keys of its value (`toString: length,name`). */
const prototypeSnapshot = (): string[] =>
  Object.getOwnPropertyNames(Object.prototype).map((name) => {
    const value: unknown = Object.getOwnPropertyDescriptor(Object.prototype, name)?.value;
    const keys = typeof value === 'function' ? Object.getOwnPropertyNames(value).sort() : [];
    return `${name}: ${keys.join(',')}`;
  });

describe('fillTheme (buildTheme without the schema)', () => {
  const tokens: Record<string, TokenValue> = {
    x: { type: 'string', value: 'X' },
    y: { type: 'number', value: 2, unit: 'none' },
  };

  it.each([
    'toString.x',
    'valueOf.x',
    'hasOwnProperty.y',
    'isPrototypeOf.x',
    'propertyIsEnumerable.x',
    'toLocaleString.x',
    '__defineGetter__.x',
    'a.toString.x',
  ])('builds %s as own objects and leaves Object.prototype alone', (path) => {
    const before = prototypeSnapshot();
    const theme = fillTheme({ [path]: { token: 'x', type: 'string' } }, tokens);
    expect(prototypeSnapshot()).toEqual(before);
    // The value is in the result as plain JSON, not lost on an inherited function.
    const expected = path
      .split('.')
      .reverse()
      .reduce<unknown>((inner, part) => ({ [part]: inner }), 'X');
    expect(JSON.parse(JSON.stringify(theme))).toEqual(expected);
  });

  it('puts the value on Object.prototype.toString’s place without touching the function', () => {
    const theme = fillTheme({ 'toString.x': { token: 'x', type: 'string' } }, tokens);
    expect(Object.hasOwn(Object.prototype.toString, 'x')).toBe(false);
    expect(Object.hasOwn(theme, 'toString')).toBe(true);
    expect(JSON.stringify(theme)).toBe('{"toString":{"x":"X"}}');
  });

  it('gives {} for an empty map and still checks token types', () => {
    expect(fillTheme({}, tokens)).toEqual({});
    expect(errorOf(() => fillTheme({ a: { token: 'y', type: 'color' } }, tokens)).code).toBe(
      'INVALID_THEME_TOKEN',
    );
  });
});

describe('themeSpecSchema', () => {
  it('accepts paths of 1 and 6 identifiers, $ and _ included (boundary)', () => {
    expect(
      themeIssues({
        map: {
          spacing: { token: 'space.4', type: 'number' },
          'a.b.c.d.e.f': { token: 'x', type: 'string' },
          '$x._y.z9': { token: 'x', type: 'string' },
        },
      }),
    ).toBe('');
  });

  it.each([
    ['7 segments', 'a.b.c.d.e.f.g'],
    ['an empty segment', 'palette..main'],
    ['a leading dot', '.palette'],
    ['a trailing dot', 'palette.'],
    ['the empty path', ''],
    ['a segment starting with a digit', 'palette.0'],
    ['a hyphen', 'font-family'],
    ['a reserved segment', 'palette.__proto__'],
    ['constructor', 'constructor.x'],
    ['toString', 'toString.x'],
    ['valueOf', 'valueOf'],
    ['hasOwnProperty', 'hasOwnProperty.y'],
    ['a later Object.prototype member', 'palette.isPrototypeOf'],
    ['__defineGetter__', '__defineGetter__.x'],
  ])('rejects a path with %s', (_case, path) => {
    expect(themeIssues({ map: { [path]: { token: 'x', type: 'string' } } })).toContain('map');
  });

  it('rejects a path that is the start of another', () => {
    expect(
      themeIssues({
        map: {
          'palette.primary': { token: 'x', type: 'color' },
          'palette.primary.main': { token: 'y', type: 'color' },
        },
      }),
    ).toBe('map.palette.primary: "palette.primary" is the start of "palette.primary.main"');
  });

  it('allows paths that only share a prefix of characters', () => {
    expect(
      themeIssues({
        map: {
          'palette.primary': { token: 'x', type: 'color' },
          'palette.primaryDark': { token: 'y', type: 'color' },
        },
      }),
    ).toBe('');
  });

  it.each([
    ['a token name with uppercase', { map: { a: { token: 'Color.primary', type: 'color' } } }],
    ['an empty token', { map: { a: { token: '', type: 'color' } } }],
    ['an unknown type', { map: { a: { token: 'x', type: 'boolean' } } }],
    ['a factory without exportName', { factory: { importPath: 'x' }, map: {} }],
    [
      'a factory exportName with a dot',
      { factory: { importPath: 'x', exportName: 'a.b' }, map: {} },
    ],
    ['a missing map', {}],
    ['an unknown key', { map: {}, extra: 1 }],
  ])('rejects %s', (_case, input) => {
    expect(themeIssues(input)).not.toBe('');
  });

  it.each(['default', 'class', 'import'])(
    'rejects the reserved word %s as factory exportName',
    (name) => {
      expect(themeIssues({ factory: { importPath: 'x', exportName: name }, map: {} })).toBe(
        'factory.exportName: must be a JS identifier that is not a reserved word',
      );
    },
  );

  it('accepts createTheme as factory exportName', () => {
    expect(themeIssues({ factory: { importPath: 'x', exportName: 'createTheme' }, map: {} })).toBe(
      '',
    );
  });
});

describe('ProviderSpec.themeProp', () => {
  const provider = (extra: Partial<ProviderSpec>): ProviderSpec => ({
    importPath: '@mui/material/styles',
    exportName: 'ThemeProvider',
    ...extra,
  });

  it('accepts a themeProp when the pack has a theme', () => {
    const input = pack('mui', [], {
      theme: MUI_THEME,
      providers: [provider({ themeProp: 'theme', props: { 'data-x': 1 } })],
    });
    const registry = createRegistry();
    registry.registerPack(input);
    expect(registry.packs()[0]?.providers?.[0]?.themeProp).toBe('theme');
  });

  it('rejects a themeProp on a pack without theme', () => {
    expect(packIssues(pack('mui', [], { providers: [provider({ themeProp: 'theme' })] }))).toBe(
      'providers.0.themeProp: the pack has no theme to pass',
    );
  });

  it('rejects children as the themeProp', () => {
    expect(
      packIssues(
        pack('mui', [], { theme: MUI_THEME, providers: [provider({ themeProp: 'children' })] }),
      ),
    ).toContain('providers.0.themeProp: children is where the app goes');
  });

  it('rejects a themeProp that is also a key of props', () => {
    expect(
      packIssues(
        pack('mui', [], {
          theme: MUI_THEME,
          providers: [provider({ themeProp: 'theme', props: { theme: {} } })],
        }),
      ),
    ).toContain('providers.0.themeProp: "theme" is also a key of props');
  });

  it.each(['', 'data-theme', '1theme', '__proto__', 'default', 'class', 'import'])(
    'rejects the themeProp %j',
    (themeProp) => {
      expect(
        packIssues(pack('mui', [], { theme: MUI_THEME, providers: [provider({ themeProp })] })),
      ).toContain('providers.0.themeProp');
    },
  );

  it.each(['default', 'class', 'import'])(
    'rejects the reserved word %s as provider exportName',
    (name) => {
      expect(packIssues(pack('mui', [], { providers: [provider({ exportName: name })] }))).toBe(
        'providers.0.exportName: must be a JS identifier that is not a reserved word',
      );
    },
  );

  it('accepts ThemeProvider and createTheme as provider exportName', () => {
    expect(
      packIssues(pack('mui', [], { providers: [provider({ exportName: 'createTheme' })] })),
    ).toBe('');
  });
});

describe('isExactVersion and pack versions', () => {
  it.each(['1.2.3', '1.0.0-beta.1', '0.0.0'])('accepts %s', (version) => {
    expect(isExactVersion(version)).toBe(true);
    expect(packIssues(pack('p', [], { version, dependencies: { x: version } }))).toBe('');
  });

  it.each(['^1.2.3', '~1', '1.x', '*', 'latest', '1.2', '', '01.2.3', '1.0.0-01'])(
    'refuses %j',
    (version) => {
      expect(isExactVersion(version)).toBe(false);
      expect(packIssues(pack('p', [], { version }))).toContain('version:');
    },
  );

  it('rejects a dependency with a leading zero', () => {
    expect(packIssues(pack('p', [], { dependencies: { x: '1.02.3' } }))).toContain(
      'dependencies.x: x "1.02.3"',
    );
  });

  it('rejects a dependency range, naming the package and the value', () => {
    const issues = packIssues(
      pack('p', [], { dependencies: { '@mui/material': '^7.0.0', react: '19.3.1' } }),
    );
    expect(issues).toBe(
      'dependencies.@mui/material: @mui/material "^7.0.0" is not an exact version such as 1.2.3 (no range or tag)',
    );
  });

  it('reports every bad dependency through registerPack as INVALID_PACK', () => {
    const input: ComponentPack = pack('p', [], {
      dependencies: { a: '~1.0.0', b: '1.0.0', c: 'next' },
    });
    const error = errorOf(() => createRegistry().registerPack(input));
    expect(error.code).toBe('INVALID_PACK');
    expect(error.message).toContain('dependencies.a:');
    expect(error.message).toContain('dependencies.c:');
    expect(error.message).not.toContain('dependencies.b:');
  });
});
