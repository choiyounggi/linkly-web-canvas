import type { TokenValue } from '@linkly/ir';
import { StyleError, tokenValueToCss } from '@linkly/style';
import { isThemeColor } from './theme';
import type { ComponentPack, ThemeValueType } from './types';

/**
 * Two `:root` make the specificity (0,2,0), so these values beat the pack
 * CSS's own `:root` defaults whichever of the two is loaded first.
 */
const SELECTOR = ':root:root';

/**
 * The token's value as CSS, or undefined where `buildTheme` would skip or
 * refuse it, and for a number without a unit: libraries put these variables in
 * `calc(var(--radius) - 2px)`, which `8` makes invalid.
 */
function usableValue(
  name: string,
  value: TokenValue | undefined,
  type: ThemeValueType,
): string | undefined {
  if (value === undefined || value.type !== type) return undefined;
  if (value.type === 'color' && !isThemeColor(value.value)) return undefined;
  if (value.type === 'number' && value.unit !== 'px') return undefined;
  try {
    return tokenValueToCss(name, value);
  } catch (error) {
    // Text that would break out of the declaration.
    if (error instanceof StyleError) return undefined;
    throw error;
  }
}

/**
 * The rule that sets `pack.cssVars` from the design tokens, or `''` when no
 * variable gets a value. Values are the tokens' own (`#3366ff`, `8px`), never
 * `var(--color-primary)`: a library maps `--color-primary` back to `--primary`,
 * which would make a cycle. A variable whose token is missing, of another
 * type, not an `isThemeColor` color or a number not in px is left out, so the
 * library's default stays.
 */
export function packCssVars(
  pack: Pick<ComponentPack, 'cssVars'>,
  tokens: Readonly<Record<string, TokenValue>>,
): string {
  const lines = Object.entries(pack.cssVars ?? {}).flatMap(([name, { token, type }]) => {
    const value = usableValue(
      token,
      Object.hasOwn(tokens, token) ? tokens[token] : undefined,
      type,
    );
    return value === undefined ? [] : [`  ${name}: ${value};`];
  });
  return lines.length === 0 ? '' : `${SELECTOR} {\n${lines.join('\n')}\n}\n`;
}
