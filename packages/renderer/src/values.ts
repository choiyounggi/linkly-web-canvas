import type { CanvasDocument } from '@linkly/ir';

export type ResolveBinding = (name: string) => unknown;

/** Own-property lookup, so ids such as 'constructor' never hit Object.prototype. */
export const lookup = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * `{ token: string }` or `{ bind: string }` with nothing else (IR strict
 * objects); a binding in props may also carry `sample`.
 */
function refName(value: unknown, key: 'token' | 'bind'): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const extra = keys.length === 2 && key === 'bind' && keys.includes('sample');
  if (!keys.includes(key) || (keys.length !== 1 && !extra)) return undefined;
  const name: unknown = (value as Record<string, unknown>)[key];
  return typeof name === 'string' ? name : undefined;
}

/**
 * A prop value as a component receives it: a fixed value as is, a token as
 * its value (a number token stays a number, px or not; a missing token is
 * undefined), a binding as `resolveBinding(name)`. `isData`: the prop's spec
 * is `type: 'data'`, so while resolveBinding gives undefined its example data
 * (`sample`) stands in; any other prop ignores a sample (an object is no text).
 */
export function resolveValue(
  value: unknown,
  tokens: CanvasDocument['tokens'],
  resolveBinding: ResolveBinding,
  isData: boolean,
): unknown {
  const token = refName(value, 'token');
  if (token !== undefined) return lookup(tokens, token)?.value;
  const bind = refName(value, 'bind');
  if (bind === undefined) return value;
  const resolved = resolveBinding(bind);
  return resolved === undefined && isData ? (value as { sample?: unknown }).sample : resolved;
}
