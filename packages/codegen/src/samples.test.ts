// Types of bound data props from example data (T3.6): dataTypeOf and its use in generatePage.
import type { CanvasDocument } from '@linkly/ir';
import type { ComponentManifest } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { CodegenError, generatePage, type GeneratedPage } from './index';
import { dataTypeOf, dataTypeText, sampleTypeText, type DataSpec } from './samples';
import { pack, pageDoc, testRegistry } from './test-helpers';

const ROWS: DataSpec = { shape: 'array', fieldsFrom: 'columns' };
const COLUMNS = [
  { key: 'name', header: '이름' },
  { key: 'email', header: '메일' },
  { key: 'role', header: '역할' },
];

describe('dataTypeOf / sampleTypeText', () => {
  it('(a) keeps the spec fields and accepts a sample that matches them exactly', () => {
    const spec: DataSpec = { shape: 'array', fields: { name: 'string', age: 'number' } };
    const value = { bind: 'people', sample: [{ name: 'Kim', age: 3 }] };
    expect(sampleTypeText(spec, value, {})).toEqual({
      ok: true,
      text: 'Array<{ name: string; age: number }>',
    });
    expect(sampleTypeText(spec, { bind: 'people' }, {})).toEqual({
      ok: true,
      text: 'Array<{ name: string; age: number }>',
    });
  });

  it.each<[string, unknown, string]>([
    ['an unknown key', [{ name: 'Kim', age: 3, extra: 1 }], 'unknownKey'],
    ['a missing key', [{ name: 'Kim' }], 'missingKey'],
    ['a null value', [{ name: null, age: 3 }], 'nullValue'],
    ['a value of another type', [{ name: 'Kim', age: '3' }], 'wrongType'],
    ['one row where the spec wants an array', { name: 'Kim', age: 3 }, 'shape'],
  ])('(a) refuses a sample with %s', (_name, sample, kind) => {
    const spec: DataSpec = { shape: 'array', fields: { name: 'string', age: 'number' } };
    const result = dataTypeOf(spec, { bind: 'people', sample }, {});
    expect(result).toMatchObject({ ok: false, code: 'INVALID_SAMPLE', problem: { kind } });
  });

  it('(b) infers fields in first-seen order, optional where a row lacks one or has null', () => {
    const sample = [
      { name: 'Kim', age: 3 },
      { name: 'Lee', admin: true, age: null },
    ];
    expect(sampleTypeText(ROWS, { bind: 'users', sample }, { columns: COLUMNS })).toEqual({
      ok: true,
      text: 'Array<{ name: string; age?: number; admin?: boolean }>',
    });
    expect(sampleTypeText({ shape: 'object' }, { bind: 'me', sample: { id: 1 } }, {})).toEqual({
      ok: true,
      text: '{ id: number }',
    });
  });

  it('(b) refuses a field holding two types, or null in every row', () => {
    const mixed = dataTypeOf(ROWS, { bind: 'u', sample: [{ id: 1 }, { id: '2' }] }, {});
    expect(mixed).toMatchObject({
      ok: false,
      problem: { kind: 'mixedTypes', key: 'id', types: ['number', 'string'] },
    });
    const allNull = dataTypeOf(ROWS, { bind: 'u', sample: [{ id: null }, {}] }, {});
    expect(allNull).toMatchObject({ ok: false, problem: { kind: 'allNull', key: 'id' } });
  });

  it('refuses an array whose every row is empty, with or without fieldsFrom; [] and {} stay', () => {
    for (const sample of [[{}], [{}, {}]]) {
      for (const siblings of [{ columns: COLUMNS }, {}]) {
        expect(dataTypeOf(ROWS, { bind: 'users', sample }, siblings)).toMatchObject({
          ok: false,
          code: 'INVALID_SAMPLE',
          problem: { kind: 'emptyRows' },
        });
      }
    }
    expect(sampleTypeText(ROWS, { bind: 'users', sample: [] }, { columns: COLUMNS })).toEqual({
      ok: true,
      text: 'Array<{ name: string; email: string; role: string }>',
    });
    expect(sampleTypeText({ shape: 'object' }, { bind: 'me', sample: {} }, {})).toEqual({
      ok: true,
      text: 'Record<string, unknown>',
    });
  });

  it('(c) types an empty sample from the column keys of the fieldsFrom prop, in order', () => {
    expect(sampleTypeText(ROWS, { bind: 'users', sample: [] }, { columns: COLUMNS })).toEqual({
      ok: true,
      text: 'Array<{ name: string; email: string; role: string }>',
    });
    // No sample at all, duplicate and malformed columns: one field per distinct string key.
    const columns = [...COLUMNS, { key: 'name', header: 'again' }, { header: 'no key' }, 'x'];
    expect(sampleTypeText(ROWS, { bind: 'users' }, { columns })).toEqual({
      ok: true,
      text: 'Array<{ name: string; email: string; role: string }>',
    });
  });

  it('(d) falls back to Record<string, unknown> when the columns are bound, empty or absent', () => {
    for (const siblings of [{ columns: { bind: 'cols' } }, { columns: [] }, {}]) {
      expect(sampleTypeText(ROWS, { bind: 'users', sample: [] }, siblings)).toEqual({
        ok: true,
        text: 'Array<Record<string, unknown>>',
      });
    }
    expect(sampleTypeText({ shape: 'object' }, { bind: 'me' }, {})).toEqual({
      ok: true,
      text: 'Record<string, unknown>',
    });
  });

  it('quotes keys that are not identifiers', () => {
    const value = { bind: 'u', sample: [{ 'first name': 'Kim', "it's": 1, ok: true }] };
    expect(sampleTypeText(ROWS, value, {})).toEqual({
      ok: true,
      text: `Array<{ 'first name': string; "it's": number; ok: boolean }>`,
    });
    expect(dataTypeText({ kind: 'object', fields: {} })).toBe('{}');
  });

  it('refuses a sample that breaks the IR limits', () => {
    const sample = Array.from({ length: 51 }, () => ({ a: 1 }));
    expect(dataTypeOf(ROWS, { bind: 'u', sample }, {})).toMatchObject({
      ok: false,
      problem: { kind: 'limit' },
    });
  });
});

/** `kit/Sheet`: a Table-like component (columns with key, rows fieldsFrom columns). */
const KIT: { id: string; manifests: ComponentManifest[] } = {
  id: 'kit',
  manifests: [
    {
      name: 'Sheet',
      category: '데이터',
      importPath: '@/design/components/Sheet',
      props: {
        columns: { type: 'data', shape: 'array', fields: { key: 'string', header: 'string' } },
        rows: { type: 'data', shape: 'array', fieldsFrom: 'columns' },
        people: { type: 'data', shape: 'array', fields: { name: 'string' } },
        title: { type: 'text' },
        onPick: { type: 'event', signature: '() => void' },
      },
      style: { target: 'className' },
      defaultSize: { width: 'hug', height: 'hug' },
      canHaveChildren: false,
    },
  ],
};
const registry = testRegistry([KIT]);
const generate = (doc: CanvasDocument) => generatePage(doc, 'p1', { registry });
const file = (page: GeneratedPage, kind: 'view' | 'developer'): string =>
  page.files[kind === 'view' ? 0 : 3]?.content ?? '';
const sheet = (id: string, extra: Parameters<typeof pack>[2]) => pack(id, 'Sheet', extra, 'kit');

async function failure(doc: CanvasDocument): Promise<CodegenError> {
  const error: unknown = await generate(doc).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('generatePage with example data', () => {
  it('types rows bound with an empty sample from the column keys (the plan’s edge case)', async () => {
    const page = await generate(
      pageDoc(
        ['s'],
        [sheet('s', { props: { columns: COLUMNS, rows: { bind: 'users', sample: [] } } })],
      ),
    );
    expect(file(page, 'view')).toContain(
      '  users: Array<{ name: string; email: string; role: string }>;\n',
    );
    expect(file(page, 'developer')).toContain("const users: HomeViewProps['users'] = [];");
  });

  it('types rows from an inferred sample and writes the sample (nulls left out) to the developer file', async () => {
    const sample = [
      { name: 'Kim', 'e-mail': 'kim@example.com' },
      { name: 'Lee', 'e-mail': null },
    ];
    const page = await generate(
      pageDoc(
        ['s'],
        [sheet('s', { props: { columns: COLUMNS, rows: { bind: 'users', sample } } })],
      ),
    );
    expect(file(page, 'view')).toContain("  users: Array<{ name: string; 'e-mail'?: string }>;\n");
    expect(file(page, 'developer')).toContain(
      "const users: HomeViewProps['users'] = [\n    { name: 'Kim', 'e-mail': 'kim@example.com' },\n    { name: 'Lee' },\n  ];",
    );
  });

  it('keeps Array<Record<string, unknown>> when the columns are themselves bound', async () => {
    const out = file(
      await generate(
        pageDoc(
          ['s'],
          [
            sheet('s', {
              props: { columns: { bind: 'cols' }, rows: { bind: 'users', sample: [] } },
            }),
          ],
        ),
      ),
      'view',
    );
    expect(out).toContain('  users: Array<Record<string, unknown>>;\n');
    expect(out).toContain('  cols: Array<{ key: string; header: string }>;\n');
  });

  it('refuses a sample that does not match the spec fields with INVALID_SAMPLE on the node', async () => {
    const error = await failure(
      pageDoc(['s'], [sheet('s', { props: { people: { bind: 'p', sample: [{ name: 1 }] } } })]),
    );
    expect(error.code).toBe('INVALID_SAMPLE');
    expect(error.nodeId).toBe('s');
    expect(error.message).toContain('row 0 key "name" must be a string');
  });

  it('refuses rows bound with [{}] or [{}, {}] even when the columns give the type', async () => {
    for (const sample of [[{}], [{}, {}]]) {
      const error = await failure(
        pageDoc(
          ['s'],
          [sheet('s', { props: { columns: COLUMNS, rows: { bind: 'users', sample } } })],
        ),
      );
      expect(error.code).toBe('INVALID_SAMPLE');
      expect(error.message).toContain('every row of the sample is empty');
    }
  });

  it('refuses example data on a prop that is not data', async () => {
    const error = await failure(
      pageDoc(['s'], [sheet('s', { props: { title: { bind: 't', sample: { a: 'x' } } } })]),
    );
    expect(error.code).toBe('INVALID_SAMPLE');
  });

  it('reports BIND_TYPE_CONFLICT for one binding typed differently by two samples', async () => {
    const error = await failure(
      pageDoc(
        ['a', 'b'],
        [
          sheet('a', { props: { rows: { bind: 'users', sample: [{ id: 1 }] } } }),
          sheet('b', { props: { rows: { bind: 'users', sample: [{ id: 'x' }] } } }),
        ],
      ),
    );
    expect(error.code).toBe('BIND_TYPE_CONFLICT');
  });

  it('refuses a handler a prop may not have (key, children) with INVALID_BINDING', async () => {
    for (const handler of ['key', 'children']) {
      const error = await failure(pageDoc(['s'], [sheet('s', { events: { onPick: handler } })]));
      expect(error.code).toBe('INVALID_BINDING');
    }
    const ok = file(
      await generate(pageDoc(['s'], [sheet('s', { events: { onPick: 'onCreate' } })])),
      'view',
    );
    expect(ok).toContain('  onCreate?: () => void;\n');
  });
});
