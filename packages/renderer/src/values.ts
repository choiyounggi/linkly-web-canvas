import type { CanvasDocument } from '@linkly/ir';

export type ResolveBinding = (name: string) => unknown;

/** Own-property lookup, so ids such as 'constructor' never hit Object.prototype. */
export const lookup = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** `{ token: string }` or `{ bind: string }` with nothing else (IR strict objects). */
function refName(value: unknown, key: 'token' | 'bind'): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== key) return undefined;
  const name: unknown = (value as Record<string, unknown>)[key];
  return typeof name === 'string' ? name : undefined;
}

/**
 * A prop value as a component receives it: a fixed value as is, a token as
 * its value (a number token stays a number, px or not; a missing token is
 * undefined), a binding as `resolveBinding(name)`.
 */
export function resolveValue(
  value: unknown,
  tokens: CanvasDocument['tokens'],
  resolveBinding: ResolveBinding,
): unknown {
  const token = refName(value, 'token');
  if (token !== undefined) return lookup(tokens, token)?.value;
  const bind = refName(value, 'bind');
  if (bind !== undefined) return resolveBinding(bind);
  return value;
}
