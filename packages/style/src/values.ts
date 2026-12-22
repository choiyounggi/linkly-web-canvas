import {
  isValidTokenName,
  TOKEN_NAME_MAX,
  tokenVarName,
  type CanvasDocument,
  type TokenValue,
} from '@linkly/ir';
import { StyleError } from './errors';

// Characters that could end a declaration, open or close a block, leave a
// <style> element, start an escape or a comment. Newlines include \f (CSS).
const FORBIDDEN = /[;{}<>\\\n\r\f]|\/\*/;

/** 'color.primary' → '--color-primary'. Throws INVALID_TOKEN_NAME for a name the IR's isValidTokenName refuses. */
export function cssVarName(name: string): string {
  if (!isValidTokenName(name)) {
    throw new StyleError(
      'INVALID_TOKEN_NAME',
      `token name ${JSON.stringify(name)} must be lowercase letters and digits joined by . or - (at most ${TOKEN_NAME_MAX} characters)`,
    );
  }
  return tokenVarName(name);
}

/** Returns `value` unchanged, or throws INVALID_VALUE if it could inject CSS. */
export function safeText(value: string, where: string): string {
  if (FORBIDDEN.test(value)) {
    throw new StyleError(
      'INVALID_VALUE',
      `${where}: ${JSON.stringify(value)} contains a forbidden character`,
    );
  }
  return value;
}

export function finite(value: number, where: string): number {
  if (!Number.isFinite(value)) {
    throw new StyleError('INVALID_VALUE', `${where}: ${String(value)} is not a finite number`);
  }
  return value;
}

/** `{ token }` → `var(--…)`; `{ bind }` → BIND_IN_STYLE; otherwise undefined. */
export function refToCss(doc: CanvasDocument, value: unknown, where: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  if ('bind' in value) {
    throw new StyleError('BIND_IN_STYLE', `${where}: data bindings are not allowed in styles`);
  }
  if ('token' in value && typeof value.token === 'string') {
    if (!Object.hasOwn(doc.tokens, value.token)) {
      throw new StyleError('TOKEN_NOT_FOUND', `${where}: token ${value.token} does not exist`);
    }
    return `var(${cssVarName(value.token)})`;
  }
  throw new StyleError('INVALID_VALUE', `${where}: ${JSON.stringify(value)} is not a CSS value`);
}

/** A number (px, or unitless when `unitless`), a string, or a token reference. */
export function valueToCss(
  doc: CanvasDocument,
  value: unknown,
  where: string,
  unitless = false,
): string {
  if (typeof value === 'number') return `${finite(value, where)}${unitless ? '' : 'px'}`;
  if (typeof value === 'string') return safeText(value, where);
  const ref = refToCss(doc, value, where);
  if (ref === undefined) {
    throw new StyleError('INVALID_VALUE', `${where}: ${JSON.stringify(value)} is not a CSS value`);
  }
  return ref;
}

/** One token's value as CSS text: a number with its px, anything else as it is. Throws INVALID_VALUE. */
export function tokenValueToCss(name: string, token: TokenValue): string {
  const where = `token ${name}`;
  if (token.type === 'number') {
    return `${finite(token.value, where)}${token.unit === 'px' ? 'px' : ''}`;
  }
  return safeText(token.value, where);
}

/**
 * Throws TOKEN_NAME_COLLISION when two token names become the same CSS
 * variable ('a.b' and 'a-b' are both --a-b), which would let one silently
 * overwrite the other. Returns the names sorted.
 */
export function checkTokenNames(tokens: CanvasDocument['tokens']): string[] {
  const names = Object.keys(tokens).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const owner = new Map<string, string>();
  for (const name of names) {
    const cssName = cssVarName(name);
    const other = owner.get(cssName);
    if (other !== undefined) {
      throw new StyleError(
        'TOKEN_NAME_COLLISION',
        `tokens ${JSON.stringify(other)} and ${JSON.stringify(name)} both become ${cssName}`,
      );
    }
    owner.set(cssName, name);
  }
  return names;
}

/** `:root { --name: value; … }` in key order, or '' when there are no tokens. */
export function tokensToCss(tokens: CanvasDocument['tokens']): string {
  const names = checkTokenNames(tokens);
  if (names.length === 0) return '';
  const lines = names.map(
    (name) => `  ${cssVarName(name)}: ${tokenValueToCss(name, tokens[name] as TokenValue)};`,
  );
  return `:root {\n${lines.join('\n')}\n}`;
}
