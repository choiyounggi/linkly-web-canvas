// Example data on a bound data prop: `{ bind: 'users', sample: [{ name: 'Kim' }] }`.
// Only a value in node.props may carry one (style and layout bindings are strict
// `{ bind }`); setProps, insert/addPage/addComponent, setComponent's
// instanceProps and validateDocument all check it with sampleProblem.

/** At most this many rows in an array sample. */
export const SAMPLE_MAX_ROWS = 50;
/** At most this many keys in one row. */
export const SAMPLE_MAX_KEYS = 30;
/** A key is 1 to this many characters. */
export const SAMPLE_MAX_KEY_LENGTH = 64;
/** A string value is at most this many characters. */
export const SAMPLE_MAX_STRING_LENGTH = 500;
/** `JSON.stringify(sample)` is at most this many characters. */
export const SAMPLE_MAX_JSON_LENGTH = 16384;

// Keys that would reach Object.prototype (schema.ts's safeName rule).
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Why a value is not a sample. `key` and `row` say where, when there is a where. */
export type SampleProblem =
  | { kind: 'shape' }
  | { kind: 'rows'; count: number }
  | { kind: 'value'; row?: number; key: string }
  | { kind: 'keys'; row?: number; count: number }
  | { kind: 'keyLength'; row?: number; key: string }
  | { kind: 'reservedKey'; row?: number; key: string }
  | { kind: 'stringLength'; row?: number; key: string }
  | { kind: 'size'; length: number };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function rowProblem(row: unknown, at: { row?: number }): SampleProblem | undefined {
  if (!isPlainObject(row)) return { kind: 'shape' };
  const keys = Object.keys(row);
  if (keys.length > SAMPLE_MAX_KEYS) return { kind: 'keys', ...at, count: keys.length };
  for (const key of keys) {
    if (RESERVED_KEYS.has(key)) return { kind: 'reservedKey', ...at, key };
    if (key.length === 0 || key.length > SAMPLE_MAX_KEY_LENGTH) {
      return { kind: 'keyLength', ...at, key };
    }
    const value = row[key];
    if (typeof value === 'string') {
      if (value.length > SAMPLE_MAX_STRING_LENGTH) return { kind: 'stringLength', ...at, key };
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) return { kind: 'value', ...at, key };
    } else if (typeof value !== 'boolean' && value !== null) {
      return { kind: 'value', ...at, key };
    }
  }
  return undefined;
}

/**
 * Why `value` is not a SampleValue, or undefined when it is one: a row
 * (primitive values only) or an array of rows, within the SAMPLE_MAX_* limits,
 * with no `__proto__`, `constructor` or `prototype` key.
 */
export function sampleProblem(value: unknown): SampleProblem | undefined {
  if (Array.isArray(value)) {
    if (value.length > SAMPLE_MAX_ROWS) return { kind: 'rows', count: value.length };
    for (const [index, row] of value.entries()) {
      const problem = rowProblem(row, { row: index });
      if (problem !== undefined) return problem;
    }
  } else {
    const problem = rowProblem(value, {});
    if (problem !== undefined) return problem;
  }
  const length = JSON.stringify(value).length;
  return length > SAMPLE_MAX_JSON_LENGTH ? { kind: 'size', length } : undefined;
}

const where = (problem: { row?: number; key?: string }): string =>
  [
    problem.row === undefined ? undefined : `row ${problem.row}`,
    problem.key === undefined ? undefined : `key ${JSON.stringify(problem.key)}`,
  ]
    .filter((part) => part !== undefined)
    .join(' ');

/** An English sentence for a problem, for op errors and validation issues. */
export function sampleProblemText(problem: SampleProblem): string {
  switch (problem.kind) {
    case 'shape':
      return 'a sample is an object of primitive values or an array of such objects';
    case 'rows':
      return `a sample has at most ${SAMPLE_MAX_ROWS} rows, not ${problem.count}`;
    case 'value':
      return `${where(problem)}: a sample value is a string, finite number, boolean or null`;
    case 'keys':
      return `${where(problem)}: a sample row has at most ${SAMPLE_MAX_KEYS} keys, not ${problem.count}`;
    case 'keyLength':
      return `${where(problem)}: a sample key is 1 to ${SAMPLE_MAX_KEY_LENGTH} characters`;
    case 'reservedKey':
      return `${where(problem)}: __proto__, constructor and prototype are not sample keys`;
    case 'stringLength':
      return `${where(problem)}: a sample string is at most ${SAMPLE_MAX_STRING_LENGTH} characters`;
    case 'size':
      return `a sample is at most ${SAMPLE_MAX_JSON_LENGTH} characters as JSON, not ${problem.length}`;
  }
}

/**
 * `value` as a binding when it is `{ bind }` or `{ bind, sample }` with a
 * string `bind` and nothing else; the sample is returned unchecked.
 */
export function bindRefOf(value: unknown): { bind: string; sample?: unknown } | undefined {
  if (!isPlainObject(value) || typeof value['bind'] !== 'string') return undefined;
  const keys = Object.keys(value);
  if (keys.length === 1) return { bind: value['bind'] };
  if (keys.length === 2 && Object.hasOwn(value, 'sample')) {
    return { bind: value['bind'], sample: value['sample'] };
  }
  return undefined;
}

/**
 * The first prop of `props` holding a binding whose sample breaks the rules,
 * with why; undefined when there is none.
 */
export function propsSampleProblem(
  props: Readonly<Record<string, unknown>>,
): { prop: string; problem: SampleProblem } | undefined {
  for (const [prop, value] of Object.entries(props)) {
    const ref = bindRefOf(value);
    if (ref === undefined || !('sample' in ref)) continue;
    const problem = sampleProblem(ref.sample);
    if (problem !== undefined) return { prop, problem };
  }
  return undefined;
}
