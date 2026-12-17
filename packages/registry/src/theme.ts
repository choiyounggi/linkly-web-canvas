import type { TokenValue } from '@linkly/ir';
import { RegistryError } from './errors';
import { formatIssues, themeSpecSchema } from './schema';
import type { ThemeSpec } from './types';

/** One value inside `rgb()`/`hsl()`: a number (decimals allowed), optionally with `%`. */
const COLOR_ARG = String.raw`(?:\d+(?:\.\d+)?|\.\d+)%?`;
/**
 * Lowercase `rgb`/`rgba`/`hsl`/`hsla` with 3 or 4 comma-separated values
 * (spaces around the commas allowed). MUI's decomposeColor compares the
 * function name in lowercase only and splits the inside on `,` only, so
 * `RGB(1,2,3)` throws in createTheme and `rgb(1 2 3)` gives NaN shades.
 */
const COLOR_FUNCTION = new RegExp(
  String.raw`^(?:rgba?|hsla?)\(${COLOR_ARG}(?:\s*,\s*${COLOR_ARG}){2,3}\)$`,
);

/**
 * A color a theme library can compute with (MUI darkens and lightens it):
 * `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` (any case), or lowercase
 * `rgb()`/`rgba()`/`hsl()`/`hsla()` with 3 or 4 comma-separated numbers.
 * Not names (`red`), `var(--x)`, `transparent`, the empty string, uppercase
 * function names or the space/slash syntax (`rgb(51 102 255 / 0.5)`).
 */
export const isThemeColor = (value: string): boolean =>
  /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) || COLOR_FUNCTION.test(value);

/**
 * The library theme object `spec` makes from the design tokens: each path of
 * `spec.map` gets its token's value (a number token's number without its
 * unit). A path whose token does not exist is left out, so no tokens give
 * `{}` (the library's default theme). Throws `RegistryError('INVALID_THEME_TOKEN')`
 * when a token's type is not the path's `type` or a color token's value is not
 * an `isThemeColor` color, and `INVALID_PACK` for a spec that breaks the
 * ThemeSpec rules.
 */
export function buildTheme(
  spec: ThemeSpec,
  tokens: Readonly<Record<string, TokenValue>>,
): Record<string, unknown> {
  const parsed = themeSpecSchema.safeParse(spec);
  if (!parsed.success) throw new RegistryError('INVALID_PACK', formatIssues(parsed.error));
  return fillTheme(parsed.data.map, tokens);
}

/**
 * buildTheme after the spec check. Not exported from index.ts; tests call it
 * with an unchecked map to see that a path like `toString.x` cannot reach
 * Object.prototype even without the schema.
 */
export function fillTheme(
  map: ThemeSpec['map'],
  tokens: Readonly<Record<string, TokenValue>>,
): Record<string, unknown> {
  const theme: Record<string, unknown> = {};
  for (const [path, { token, type }] of Object.entries(map)) {
    if (!Object.hasOwn(tokens, token)) continue;
    const value = tokens[token] as TokenValue;
    if (value.type !== type) {
      throw new RegistryError(
        'INVALID_THEME_TOKEN',
        `${path} takes a ${type} token, but ${token} is a ${value.type} token`,
      );
    }
    if (value.type === 'color' && !isThemeColor(value.value)) {
      throw new RegistryError(
        'INVALID_THEME_TOKEN',
        `${path} takes a color such as #3366ff or rgb(51, 102, 255), but ${token} is ${JSON.stringify(value.value)}`,
      );
    }
    const parts = path.split('.');
    let target = theme;
    // The schema keeps one path from being the start of another, so each step is an object.
    // Only an own value is reused: `toString` must never reach Object.prototype's function.
    for (const part of parts.slice(0, -1)) {
      if (!Object.hasOwn(target, part)) target[part] = {};
      target = target[part] as Record<string, unknown>;
    }
    target[parts[parts.length - 1] as string] = value.value;
  }
  return theme;
}
