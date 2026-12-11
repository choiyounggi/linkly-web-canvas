// The type of a bound data prop, from its spec, its example data (`sample`) and
// its sibling props. No TypeScript import: the editor reads this module
// (`@linkly/codegen/samples`) to show the generated type under the sample.
import { bindRefOf, sampleProblem } from '@linkly/ir';
import type { DataFieldType, DataPropSpec } from '@linkly/registry';

/** A data value's type: `Array<…>` or one item; no fields is `Record<string, unknown>`. */
export interface DataType {
  kind: 'array' | 'object';
  fields?: Readonly<Record<string, DataFieldType>> | undefined;
  /** Fields written `name?:`, in no particular order. */
  optional?: readonly string[] | undefined;
}

/** The parts of a data PropSpec this reads (the registry's and the editor palette's both fit). */
export type DataSpec = Pick<DataPropSpec, 'shape' | 'fields' | 'fieldsFrom'>;

/** Why a sample does not fit; `key` names the field and `row` the item (0-based) when there is one. */
export type SampleTypeProblem =
  | { kind: 'limit'; detail: string }
  | { kind: 'shape'; expected: 'array' | 'object' }
  | { kind: 'unknownKey'; row: number; key: string }
  | { kind: 'missingKey'; row: number; key: string }
  | { kind: 'nullValue'; row: number; key: string }
  | { kind: 'wrongType'; row: number; key: string; expected: DataFieldType }
  | { kind: 'mixedTypes'; key: string; types: readonly DataFieldType[] }
  | { kind: 'allNull'; key: string }
  | { kind: 'emptyRows' };

export type DataTypeResult =
  | { ok: true; type: DataType }
  | { ok: false; code: 'INVALID_SAMPLE'; message: string; problem: SampleTypeProblem };

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

type Primitive = string | number | boolean | null;
type Row = Readonly<Record<string, Primitive>>;

const fail = (problem: SampleTypeProblem): DataTypeResult => ({
  ok: false,
  code: 'INVALID_SAMPLE',
  message: problemText(problem),
  problem,
});

const at = (row: number, key: string): string => `row ${row} key ${JSON.stringify(key)}`;

function problemText(problem: SampleTypeProblem): string {
  switch (problem.kind) {
    case 'limit':
      return problem.detail;
    case 'shape':
      return `the sample must be ${problem.expected === 'array' ? 'an array of rows' : 'one row'}`;
    case 'unknownKey':
      return `${at(problem.row, problem.key)} is not a field of the prop`;
    case 'missingKey':
      return `${at(problem.row, problem.key)} is missing`;
    case 'nullValue':
      return `${at(problem.row, problem.key)} is null; the prop's fields are not nullable`;
    case 'wrongType':
      return `${at(problem.row, problem.key)} must be a ${problem.expected}`;
    case 'mixedTypes':
      return `key ${JSON.stringify(problem.key)} holds both ${problem.types.join(' and ')} values`;
    case 'allNull':
      return `key ${JSON.stringify(problem.key)} is null in every row, so it has no type`;
    case 'emptyRows':
      return 'every row of the sample is empty; leave the array empty instead';
  }
}

const primitiveType = (value: Primitive): DataFieldType | null =>
  value === null ? null : (typeof value as DataFieldType);

/** (a) Every row has exactly the spec's fields, each a non-null value of the field's type. */
function checkAgainstFields(
  rows: readonly Row[],
  fields: Readonly<Record<string, DataFieldType>>,
): SampleTypeProblem | undefined {
  for (const [index, row] of rows.entries()) {
    for (const [key, value] of Object.entries(row)) {
      if (!Object.hasOwn(fields, key)) return { kind: 'unknownKey', row: index, key };
      if (value === null) return { kind: 'nullValue', row: index, key };
      const expected = fields[key] as DataFieldType;
      if (typeof value !== expected) return { kind: 'wrongType', row: index, key, expected };
    }
    for (const key of Object.keys(fields)) {
      if (!Object.hasOwn(row, key)) return { kind: 'missingKey', row: index, key };
    }
  }
  return undefined;
}

/**
 * (b) Fields in order of first appearance, each the type of its non-null
 * values; optional when some row lacks it or has null there.
 */
function inferFields(
  rows: readonly Row[],
): DataTypeResult | { fields: Record<string, DataFieldType>; optional: string[] } {
  const types = new Map<string, Set<DataFieldType>>();
  const optional = new Set<string>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      const seen = types.get(key) ?? new Set<DataFieldType>();
      types.set(key, seen);
      const type = primitiveType(value);
      if (type === null) optional.add(key);
      else seen.add(type);
    }
  }
  for (const key of types.keys()) {
    if (rows.some((row) => !Object.hasOwn(row, key))) optional.add(key);
  }
  const fields: Record<string, DataFieldType> = {};
  for (const [key, seen] of types) {
    if (seen.size === 0) return fail({ kind: 'allNull', key });
    if (seen.size > 1) return fail({ kind: 'mixedTypes', key, types: [...seen] });
    fields[key] = [...seen][0] as DataFieldType;
  }
  return { fields, optional: [...optional] };
}

/** (c) One string field per distinct string `key` of the sibling's fixed array value, in order. */
function columnFields(sibling: unknown): Record<string, DataFieldType> | undefined {
  if (!Array.isArray(sibling)) return undefined;
  const fields: Record<string, DataFieldType> = {};
  for (const item of sibling) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const key: unknown = (item as Record<string, unknown>)['key'];
    // The IR refuses these as sample keys; a column named so gets no field.
    if (typeof key !== 'string' || key === '' || key === '__proto__') continue;
    if (!Object.hasOwn(fields, key)) fields[key] = 'string';
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/**
 * The type of a data prop holding `value` (a `{ bind, sample? }`; anything
 * else counts as no sample), on a node whose props are `siblingProps`:
 * (a) the spec's fields, which the sample must match exactly (INVALID_SAMPLE
 * otherwise); (b) without them, fields inferred from a non-empty sample;
 * (c) with an empty or no sample, one string field per column `key` of the
 * fixed array in the `fieldsFrom` prop; (d) else `Record<string, unknown>`.
 */
export function dataTypeOf(
  spec: DataSpec,
  value: unknown,
  siblingProps: Readonly<Record<string, unknown>>,
): DataTypeResult {
  const ref = bindRefOf(value);
  const hasSample = ref !== undefined && 'sample' in ref;
  let rows: Row[] = [];
  if (hasSample) {
    const limit = sampleProblem(ref.sample);
    if (limit !== undefined) {
      return fail({ kind: 'limit', detail: `the sample breaks the IR's rules (${limit.kind})` });
    }
    if (Array.isArray(ref.sample) !== (spec.shape === 'array')) {
      return fail({ kind: 'shape', expected: spec.shape });
    }
    rows = (Array.isArray(ref.sample) ? ref.sample : [ref.sample]) as Row[];
    // `[{}]` has no field to infer, yet as the example const it would not
    // match a type taken from fieldsFrom; `[]` or `{}` says "no data" instead.
    if (Array.isArray(ref.sample) && rows.length > 0) {
      if (rows.every((row) => Object.keys(row).length === 0)) return fail({ kind: 'emptyRows' });
    }
  }
  if (spec.fields !== undefined) {
    const problem = checkAgainstFields(rows, spec.fields);
    return problem === undefined
      ? { ok: true, type: { kind: spec.shape, fields: spec.fields } }
      : fail(problem);
  }
  if (rows.some((row) => Object.keys(row).length > 0)) {
    const inferred = inferFields(rows);
    if ('ok' in inferred) return inferred;
    return {
      ok: true,
      type: {
        kind: spec.shape,
        fields: inferred.fields,
        ...(inferred.optional.length > 0 && { optional: inferred.optional }),
      },
    };
  }
  if (spec.fieldsFrom !== undefined && Object.hasOwn(siblingProps, spec.fieldsFrom)) {
    const fields = columnFields(siblingProps[spec.fieldsFrom]);
    if (fields !== undefined) return { ok: true, type: { kind: spec.shape, fields } };
  }
  return { ok: true, type: { kind: spec.shape } };
}

/** A key as Prettier writes it in a type: bare when an identifier, else in quotes. */
function keyText(key: string): string {
  if (IDENTIFIER.test(key)) return key;
  const quote = key.includes("'") && !key.includes('"') ? '"' : "'";
  const escaped = key.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}

/** `Array<{ name: string; email?: string }>`, as the generated view file writes it. */
export function dataTypeText(type: DataType): string {
  const optional = new Set(type.optional ?? []);
  const item =
    type.fields === undefined
      ? 'Record<string, unknown>'
      : Object.keys(type.fields).length === 0
        ? '{}'
        : `{ ${Object.entries(type.fields)
            .map(([key, field]) => `${keyText(key)}${optional.has(key) ? '?' : ''}: ${field}`)
            .join('; ')} }`;
  return type.kind === 'array' ? `Array<${item}>` : item;
}

/** dataTypeOf, with the type as text (see dataTypeText). */
export function sampleTypeText(
  spec: DataSpec,
  value: unknown,
  siblingProps: Readonly<Record<string, unknown>>,
):
  | { ok: true; text: string }
  | { ok: false; code: 'INVALID_SAMPLE'; message: string; problem: SampleTypeProblem } {
  const result = dataTypeOf(spec, value, siblingProps);
  return result.ok ? { ok: true, text: dataTypeText(result.type) } : result;
}
