import { describe, expect, it } from 'vitest';
import { OpError, type OpErrorCode } from './errors';
import { applyOp } from './ops';
import {
  bindRefOf,
  SAMPLE_MAX_JSON_LENGTH,
  SAMPLE_MAX_KEY_LENGTH,
  SAMPLE_MAX_KEYS,
  SAMPLE_MAX_ROWS,
  SAMPLE_MAX_STRING_LENGTH,
  sampleProblem,
} from './samples';
import { documentSchema } from './schema';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, Op } from './types';
import { validateDocument } from './validate';

const expectOpError = (fn: () => unknown, code: OpErrorCode): void => {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OpError);
  expect((caught as OpError).code).toBe(code);
};

/** A row with `count` keys k0, k1, …. */
const rowWithKeys = (count: number): Record<string, number> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));

/** An array sample whose JSON is exactly `length` characters. */
function sampleOfJsonLength(length: number): Record<string, string>[] {
  // `[{"a":"…"}]` is 10 characters plus the string; split over rows to keep each string short.
  const rows: Record<string, string>[] = [];
  let left = length - 2; // the brackets
  while (left > 0) {
    const comma = rows.length > 0 ? 1 : 0;
    const text = Math.min(SAMPLE_MAX_STRING_LENGTH, left - comma - 8);
    rows.push({ a: 'x'.repeat(text) });
    left -= comma + 8 + text;
  }
  return rows;
}

describe('sampleProblem', () => {
  it.each<[string, unknown]>([
    ['an array of rows', [{ name: 'Kim', age: 3, admin: true, note: null }, { name: 'Lee' }]],
    ['one row', { title: 'Hi', count: 0 }],
    ['an empty array', []],
    ['an empty row', {}],
    ['rows with odd keys', [{ 'first name': 'Kim', 'e-mail': 'a@b' }]],
  ])('accepts %s', (_name, value) => {
    expect(sampleProblem(value)).toBeUndefined();
  });

  it.each<[string, unknown, string]>([
    ['a string', 'users', 'shape'],
    ['null', null, 'shape'],
    ['an array of strings', ['a'], 'shape'],
    ['a nested array', [[{ a: 1 }]], 'shape'],
    ['a nested object value', { user: { name: 'Kim' } }, 'value'],
    ['an array value', [{ tags: ['a'] }], 'value'],
    ['NaN', { n: Number.NaN }, 'value'],
    ['Infinity', { n: Number.POSITIVE_INFINITY }, 'value'],
    ['an empty key', { '': 1 }, 'keyLength'],
  ])('refuses %s', (_name, value, kind) => {
    expect(sampleProblem(value)?.kind).toBe(kind);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('refuses the key %s', (key) => {
    const row = JSON.parse(`{${JSON.stringify(key)}: 1}`) as unknown;
    expect(sampleProblem([row])).toEqual({ kind: 'reservedKey', row: 0, key });
  });

  // Each limit: the boundary passes, one more is refused.
  it.each<[string, (n: number) => unknown, number, string]>([
    ['rows', (n) => Array.from({ length: n }, () => ({ a: 1 })), SAMPLE_MAX_ROWS, 'rows'],
    ['keys', (n) => rowWithKeys(n), SAMPLE_MAX_KEYS, 'keys'],
    ['key length', (n) => ({ ['k'.repeat(n)]: 1 }), SAMPLE_MAX_KEY_LENGTH, 'keyLength'],
    ['string length', (n) => [{ s: 'x'.repeat(n) }], SAMPLE_MAX_STRING_LENGTH, 'stringLength'],
    ['JSON length', (n) => sampleOfJsonLength(n), SAMPLE_MAX_JSON_LENGTH, 'size'],
  ])('%s: the limit passes, one more is refused', (_name, make, limit, kind) => {
    const atLimit = make(limit);
    if (kind === 'size') expect(JSON.stringify(atLimit)).toHaveLength(limit);
    expect(sampleProblem(atLimit)).toBeUndefined();
    expect(sampleProblem(make(limit + 1))?.kind).toBe(kind);
  });
});

describe('bindRefOf', () => {
  it('reads { bind } and { bind, sample }', () => {
    expect(bindRefOf({ bind: 'users' })).toEqual({ bind: 'users' });
    expect(bindRefOf({ bind: 'users', sample: [] })).toEqual({ bind: 'users', sample: [] });
  });

  it.each<[string, unknown]>([
    ['another key mixed in', { bind: 'users', extra: 1 }],
    ['three keys', { bind: 'users', sample: [], extra: 1 }],
    ['a non-string bind', { bind: 1 }],
    ['a token', { token: 'x' }],
    ['an array', [{ bind: 'x' }]],
    ['null', null],
  ])('is undefined for %s', (_name, value) => {
    expect(bindRefOf(value)).toBeUndefined();
  });
});

describe('samples in the document', () => {
  const rows = [{ name: 'Kim', email: 'kim@example.com' }];

  it('setProps puts a sample in and its inverse takes it out again', () => {
    const doc = deepFreeze(sampleDocument());
    const op: Op = { t: 'setProps', id: 'cta', patch: { rows: { bind: 'users', sample: rows } } };
    const { doc: next, inverse } = applyOp(doc, op);
    expect(next.nodes['cta']?.props['rows']).toEqual({ bind: 'users', sample: rows });
    expect(validateDocument(next)).toEqual([]);
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('setProps replacing { bind, sample } with { bind } is undone by putting the sample back', () => {
    const doc = applyOp(sampleDocument(), {
      t: 'setProps',
      id: 'cta',
      patch: { rows: { bind: 'users', sample: rows } },
    }).doc;
    const { doc: next, inverse } = applyOp(doc, {
      t: 'setProps',
      id: 'cta',
      patch: { rows: { bind: 'users' } },
    });
    expect(next.nodes['cta']?.props['rows']).toEqual({ bind: 'users' });
    expect(inverse).toEqual({
      t: 'setProps',
      id: 'cta',
      patch: { rows: { bind: 'users', sample: rows } },
    });
  });

  it.each<[string, (sample: unknown) => Op]>([
    [
      'setProps',
      (sample) => ({ t: 'setProps', id: 'cta', patch: { rows: { bind: 'u', sample } } }),
    ],
    [
      'insert',
      (sample) => ({
        t: 'insert',
        parent: 'free',
        index: 0,
        nodes: [node('t', { props: { rows: { bind: 'u', sample } } })],
      }),
    ],
    [
      'addPage',
      (sample) => ({
        t: 'addPage',
        page: { id: 'p2', name: 'P', route: '/p', root: 'r2' },
        nodes: [node('r2', { props: { rows: { bind: 'u', sample } } })],
      }),
    ],
    [
      'addComponent',
      (sample) => ({
        t: 'addComponent',
        component: { id: 'c', name: 'C', root: 'c_root', props: [] },
        nodes: [node('c_root', { props: { rows: { bind: 'u', sample } } })],
      }),
    ],
  ])('%s refuses a sample past a limit with INVALID_SAMPLE and keeps the document', (_n, make) => {
    const doc = deepFreeze(sampleDocument());
    const tooMany = Array.from({ length: SAMPLE_MAX_ROWS + 1 }, () => ({ a: 1 }));
    expectOpError(() => applyOp(doc, make(tooMany)), 'INVALID_SAMPLE');
    expectOpError(() => applyOp(doc, make({ user: { nested: true } })), 'INVALID_SAMPLE');
    expect(() => applyOp(doc, make([]))).not.toThrow();
  });

  it('setComponent refuses a bad sample in instanceProps with INVALID_SAMPLE', () => {
    const doc = deepFreeze(
      applyOp(sampleDocument(), {
        t: 'addComponent',
        component: {
          id: 'c',
          name: 'C',
          root: 'c_root',
          props: [{ name: 'rows', target: { node: 'c_root', field: 'props.rows' } }],
        },
        nodes: [node('c_root')],
      }).doc,
    );
    const withInstance = deepFreeze(
      applyOp(doc, {
        t: 'insert',
        parent: 'free',
        index: 0,
        nodes: [
          node('i', {
            kind: 'instance',
            component: { source: 'local', id: 'c' },
            layout: { mode: 'none' },
          }),
        ],
      }).doc,
    );
    const op = (sample: unknown): Op => ({
      t: 'setComponent',
      id: 'c',
      patch: {},
      instanceProps: { i: { rows: { bind: 'u', sample } } },
    });
    expectOpError(() => applyOp(withInstance, op({ user: { nested: true } })), 'INVALID_SAMPLE');
    const ownProto: unknown = JSON.parse('[{"__proto__": 1}]');
    expectOpError(() => applyOp(withInstance, op(ownProto)), 'INVALID_SAMPLE');
    expect(applyOp(withInstance, op([])).doc.nodes['i']?.props['rows']).toEqual({
      bind: 'u',
      sample: [],
    });
  });

  it('setProps does not check a value that only looks like a binding (another key mixed in)', () => {
    const doc = sampleDocument();
    const op: Op = {
      t: 'setProps',
      id: 'cta',
      patch: { rows: { bind: 'u', sample: 'not checked', note: 1 } },
    };
    expect(applyOp(doc, op).doc.nodes['cta']?.props['rows']).toEqual({
      bind: 'u',
      sample: 'not checked',
      note: 1,
    });
  });

  it('validateDocument reports a bad sample with its path', () => {
    const doc: CanvasDocument = sampleDocument();
    doc.nodes['free'] = node('free', {
      layout: { mode: 'free' },
      props: {
        good: { bind: 'a', sample: rows },
        bad: { bind: 'b', sample: [{ s: 'x'.repeat(SAMPLE_MAX_STRING_LENGTH + 1) }] },
      },
    });
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['INVALID_SAMPLE', ['nodes', 'free', 'props', 'bad', 'sample']],
    ]);
  });

  it('the schema refuses a sample on a binding outside node.props', () => {
    const doc = sampleDocument() as unknown as { nodes: Record<string, Record<string, unknown>> };
    (doc.nodes['hero'] as { style: Record<string, unknown> }).style['background'] = {
      bind: 'theme.bg',
      sample: { a: 'x' },
    };
    expect(documentSchema.safeParse(doc).success).toBe(false);
    (doc.nodes['hero'] as { style: Record<string, unknown> }).style['background'] = {
      bind: 'theme.bg',
    };
    expect(documentSchema.safeParse(doc).success).toBe(true);
  });
});

describe('event and handler names', () => {
  it.each(['key', 'children', 'className', 'style', 'ref', 'toString'])(
    'setEvent refuses the prop-reserved handler %s',
    (handler) => {
      const doc = deepFreeze(sampleDocument());
      expectOpError(
        () => applyOp(doc, { t: 'setEvent', id: 'cta', event: 'onClick', handler }),
        'INVALID_OP',
      );
    },
  );

  it.each(['click', 'on-click', 'onclick', 'on'])('setEvent refuses the event key %s', (event) => {
    const doc = deepFreeze(sampleDocument());
    expectOpError(
      () => applyOp(doc, { t: 'setEvent', id: 'cta', event, handler: 'onGo' }),
      'INVALID_OP',
    );
  });

  it('setEvent takes onX keys and a handler a prop may have, and null removes a bad key', () => {
    const doc = sampleDocument();
    const set = applyOp(doc, { t: 'setEvent', id: 'cta', event: 'onRowClick2', handler: 'onGo' });
    expect(set.doc.nodes['cta']?.events).toEqual({ onRowClick2: 'onGo' });
    const damaged = sampleDocument();
    damaged.nodes['cta'] = { ...damaged.nodes['cta']!, events: { click: 'onGo' } };
    const repaired = applyOp(damaged, { t: 'setEvent', id: 'cta', event: 'click', handler: null });
    expect(repaired.doc.nodes['cta']?.events).toBeUndefined();
  });

  it('insert refuses a node whose handler is prop-reserved or whose event key is not onX', () => {
    const doc = deepFreeze(sampleDocument());
    const insert = (events: Record<string, string>): Op => ({
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [node('n', { events })],
    });
    expectOpError(() => applyOp(doc, insert({ onClick: 'children' })), 'INVALID_OP');
    expectOpError(() => applyOp(doc, insert({ click: 'onGo' })), 'INVALID_OP');
    expect(() => applyOp(doc, insert({ onClick: 'onGo' }))).not.toThrow();
  });

  it('validateDocument reports a prop-reserved handler and a non-onX event key', () => {
    const doc = sampleDocument();
    doc.nodes['free'] = node('free', {
      layout: { mode: 'free' },
      events: { onClick: 'key', 'on-hover': 'onHover', onFocus: 'onFocus' },
    });
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['INVALID_EVENT_HANDLER', ['nodes', 'free', 'events', 'onClick']],
      ['INVALID_EVENT_HANDLER', ['nodes', 'free', 'events', 'on-hover']],
    ]);
  });
});
