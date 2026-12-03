// ES2023 lib has no Web Crypto types and ir may not import node:crypto, so
// declare the one global this file uses (available in browsers and Node ≥ 19).
declare const crypto: { randomUUID(): string };

/** Returns a new id for `prefix`, e.g. 'n' → 'n_1a2b3c4d5e6f'. */
export type IdGenerator = (prefix: string) => string;

const PREFIX = /^[a-z][a-z0-9]*$/;

const checkPrefix = (prefix: string): void => {
  if (!PREFIX.test(prefix)) {
    throw new TypeError(`id prefix must match ${PREFIX}, got ${JSON.stringify(prefix)}`);
  }
};

/** `${prefix}_` + the first 12 hex digits of crypto.randomUUID(). */
export const createId: IdGenerator = (prefix) => {
  checkPrefix(prefix);
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
};

/** Deterministic generator for tests: 'n' → 'n_1', 'n_2', … (one counter per prefix). */
export const createSequentialIdGenerator = (): IdGenerator => {
  const counters = new Map<string, number>();
  return (prefix) => {
    checkPrefix(prefix);
    const next = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, next);
    return `${prefix}_${next}`;
  };
};
