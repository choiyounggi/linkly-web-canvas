import { describe, expect, it } from 'vitest';
import {
  documentSchema,
  layoutSchema,
  opSchema,
  sizeSchema,
  styleSchema,
  tokenValueSchema,
} from './schema';
import { node, sampleDocument } from './test-helpers';

type Json = Record<string, unknown>;
const clone = (): Json => JSON.parse(JSON.stringify(sampleDocument())) as Json;

/** Sets the value at `path` (creating nothing) on a JSON clone. */
const set = (doc: Json, path: (string | number)[], value: unknown): Json => {
  let target = doc as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) target = target[key] as Record<string | number, unknown>;
  const last = path[path.length - 1] as string | number;
  if (value === undefined) delete target[last];
  else target[last] = value;
  return doc;
};

describe('documentSchema', () => {
  it('accepts the sample document and an empty one', () => {
    expect(documentSchema.safeParse(sampleDocument()).success).toBe(true);
    expect(
      documentSchema.safeParse({
        schemaVersion: 1,
        pages: {},
        nodes: {},
        components: {},
        tokens: {},
      }).success,
    ).toBe(true);
  });

  // Each row breaks one field of a valid document; the first issue must point at it.
  it.each<[string, (string | number)[], unknown]>([
    ['schemaVersion 2', ['schemaVersion'], 2],
    ['missing schemaVersion', ['schemaVersion'], undefined],
    ['missing pages', ['pages'], undefined],
    ['unknown top-level key', ['extra'], {}],
    ['page route without /', ['pages', 'page_home', 'route'], 'home'],
    ['page without root', ['pages', 'page_home', 'root'], undefined],
    ['page with empty name', ['pages', 'page_home', 'name'], ''],
    ['unknown node kind', ['nodes', 'hero', 'kind'], 'widget'],
    ['node without id', ['nodes', 'hero', 'id'], undefined],
    ['node with empty id', ['nodes', 'hero', 'id'], ''],
    ['node without props', ['nodes', 'hero', 'props'], undefined],
    ['node without children', ['nodes', 'hero', 'children'], undefined],
    ['children not an array', ['nodes', 'hero', 'children'], 'title'],
    ['unknown node key', ['nodes', 'hero', 'colour'], 'red'],
    ['unknown layout mode', ['nodes', 'hero', 'layout', 'mode'], 'flex'],
    ['stack without wrap', ['nodes', 'hero', 'layout', 'wrap'], undefined],
    ['stack gap as a string', ['nodes', 'hero', 'layout', 'gap'], '8px'],
    ['unknown style key', ['nodes', 'hero', 'style', 'margin'], 4],
    ['width in px string', ['nodes', 'hero', 'style', 'width'], '120px'],
    ['opacity above 1', ['nodes', 'title', 'style', 'opacity'], 1.5],
    ['opacity below 0', ['nodes', 'title', 'style', 'opacity'], -0.1],
    ['fractional zIndex', ['nodes', 'title', 'style', 'zIndex'], 1.5],
    ['borderStyle dotted', ['nodes', 'title', 'style', 'borderStyle'], 'dotted'],
    ['token ref with extra key', ['nodes', 'title', 'style', 'color'], { token: 'a', b: 1 }],
    ['token ref with empty name', ['nodes', 'title', 'style', 'color'], { token: '' }],
    ['responsive desktop', ['nodes', 'hero', 'responsive', 'desktop'], {}],
    ['unknown state', ['nodes', 'hero', 'states', 'pressed'], {}],
    [
      'instance with a bad component ref',
      ['nodes', 'cta', 'component'],
      { source: 'npm', name: 'x' },
    ],
    ['meta.locked as a string', ['nodes', 'hero', 'meta', 'locked'], 'yes'],
    ['events handler as a number', ['nodes', 'title', 'events', 'onClick'], 1],
    [
      'source with negative start',
      ['nodes', 'title', 'source'],
      { file: 'a.tsx', start: -1, end: 2 },
    ],
    ['text as a number', ['nodes', 'title', 'text'], 5],
    ['unknown token type', ['tokens', 'color.primary', 'type'], 'gradient'],
    ['number token without unit', ['tokens', 'space.4', 'unit'], undefined],
    ['number token with em unit', ['tokens', 'space.4', 'unit'], 'em'],
    ['component without root', ['components', 'c'], { id: 'c', name: 'C' }],
  ])('rejects %s at that path', (_name, path, value) => {
    const result = documentSchema.safeParse(set(clone(), path, value));
    expect(result.success).toBe(false);
    // The issue sits at the broken field (or below it), or is an unrecognized_keys
    // issue on the parent object that names the extra key.
    const expected = path.join('.');
    const parent = path.slice(0, -1).join('.');
    const hits = (result.error?.issues ?? []).filter((issue) => {
      const p = issue.path.join('.');
      if (p === expected || p.startsWith(`${expected}.`)) return true;
      return (
        issue.code === 'unrecognized_keys' &&
        p === parent &&
        issue.keys.includes(String(path[path.length - 1]))
      );
    });
    expect(hits.length).toBeGreaterThan(0);
  });

  it('rejects an explicit undefined for an optional field (exact optional)', () => {
    const result = documentSchema.safeParse({
      ...sampleDocument(),
      nodes: { a: { ...node('a'), tag: undefined } },
    });
    expect(result.success).toBe(false);
  });
});

describe('field schemas', () => {
  it.each([0, 120, 'fill', 'hug', '50%', '33.3%'])('size accepts %j', (value) => {
    expect(sizeSchema.safeParse(value).success).toBe(true);
  });

  it.each(['auto', '50', '%', 'fill ', null, Infinity])('size rejects %j', (value) => {
    expect(sizeSchema.safeParse(value).success).toBe(false);
  });

  it('accepts an empty style and every layout mode', () => {
    expect(styleSchema.safeParse({}).success).toBe(true);
    for (const layout of [
      { mode: 'free' },
      { mode: 'none' },
      { mode: 'grid', columns: '1fr', rowGap: 0, columnGap: { token: 'space.4' } },
    ]) {
      expect(layoutSchema.safeParse(layout).success).toBe(true);
    }
  });

  it('rejects a grid with the old single gap field', () => {
    expect(layoutSchema.safeParse({ mode: 'grid', columns: '1fr', gap: 4 }).success).toBe(false);
  });

  it('accepts the three token kinds', () => {
    for (const token of [
      { type: 'color', value: '#fff' },
      { type: 'number', value: 0, unit: 'none' },
      { type: 'string', value: '' },
    ]) {
      expect(tokenValueSchema.safeParse(token).success).toBe(true);
    }
  });
});

describe('opSchema', () => {
  it('accepts one op of each kind', () => {
    const ops = [
      { t: 'insert', parent: 'a', index: 0, nodes: [node('b')] },
      { t: 'remove', id: 'a' },
      { t: 'move', id: 'a', parent: 'b', index: 0 },
      { t: 'setStyle', id: 'a', bp: 'mobile', patch: { width: null, height: 10 } },
      { t: 'setLayout', id: 'a', layout: { mode: 'free' } },
      { t: 'setText', id: 'a', text: null },
      { t: 'setProps', id: 'a', patch: { x: null } },
      { t: 'setEvent', id: 'a', event: 'onClick', handler: 'onGo' },
      { t: 'setMeta', id: 'a', patch: { hidden: true } },
      { t: 'setToken', name: 'c', value: null },
      { t: 'addPage', page: { id: 'p', name: 'P', route: '/p', root: 'r' }, nodes: [node('r')] },
      { t: 'removePage', id: 'p' },
    ];
    expect(ops.map((op) => opSchema.safeParse(op).success)).toEqual(ops.map(() => true));
  });

  it('rejects bp together with state at path state', () => {
    const result = opSchema.safeParse({
      t: 'setStyle',
      id: 'a',
      bp: 'tablet',
      state: 'hover',
      patch: {},
    });
    expect(result.error?.issues.map((i) => i.path)).toEqual([['state']]);
  });

  it.each([
    { t: 'extractComponent', ids: ['a'], name: 'X' },
    { t: 'insert', parent: 'a', index: 0, nodes: [] },
    { t: 'setStyle', id: 'a', bp: 'desktop', patch: {} },
    { t: 'setStyle', id: 'a', patch: { width: undefined } },
    { t: 'remove', id: '' },
    {},
  ])('rejects %j', (op) => {
    expect(opSchema.safeParse(op).success).toBe(false);
  });
});

describe('props', () => {
  it('rejects an undefined prop value at the props path', () => {
    const result = documentSchema.safeParse({
      ...sampleDocument(),
      nodes: { a: node('a', { props: { label: undefined } }) },
    });
    expect(result.error?.issues.map((i) => i.path)).toEqual([['nodes', 'a', 'props']]);
  });
});

describe('null prop values', () => {
  it('a document rejects a null prop value at the props path', () => {
    const result = documentSchema.safeParse({
      ...sampleDocument(),
      nodes: { a: node('a', { props: { label: null } }) },
    });
    expect(result.error?.issues.map((i) => i.path)).toEqual([['nodes', 'a', 'props']]);
  });

  it('an inserted node rejects a null prop value', () => {
    const op = { t: 'insert', parent: 'a', index: 0, nodes: [node('b', { props: { x: null } })] };
    expect(opSchema.safeParse(op).success).toBe(false);
  });

  it('a setProps patch still accepts null (it deletes the prop)', () => {
    expect(opSchema.safeParse({ t: 'setProps', id: 'a', patch: { x: null } }).success).toBe(true);
  });
});

/** Defines an own enumerable key, so `__proto__` does not hit the prototype setter. */
const put = (target: Json, key: string, value: unknown): Json =>
  Object.defineProperty(target, key, { value, enumerable: true, writable: true });

describe.each(['__proto__', 'constructor', 'prototype'])('reserved name %s', (name) => {
  it.each<[string, (doc: Json) => void]>([
    ['as a node key and id', (doc) => put(doc.nodes as Json, name, node(name))],
    ['as a child id', (doc) => set(doc, ['nodes', 'free', 'children'], [name])],
    [
      'as a props key',
      (doc) => put((doc.nodes as Record<string, Json>).cta?.props as Json, name, 1),
    ],
    [
      'as an event name',
      (doc) => put((doc.nodes as Record<string, Json>).title?.events as Json, name, 'onGo'),
    ],
    ['as a token name', (doc) => put(doc.tokens as Json, name, { type: 'string', value: '' })],
    [
      'as a page key',
      (doc) => put(doc.pages as Json, name, { id: 'p', name: 'P', route: '/p', root: 'free' }),
    ],
    ['as a page id', (doc) => set(doc, ['pages', 'page_home', 'id'], name)],
    [
      'as a component key and id',
      (doc) => put(doc.components as Json, name, { id: name, name: 'C', root: 'free' }),
    ],
  ])('is rejected %s', (_where, edit) => {
    const doc = clone();
    edit(doc);
    expect(documentSchema.safeParse(doc).success).toBe(false);
  });

  it('is rejected as a setEvent event name and a setToken name', () => {
    expect(
      opSchema.safeParse({ t: 'setEvent', id: 'a', event: name, handler: 'onGo' }).success,
    ).toBe(false);
    expect(opSchema.safeParse({ t: 'setToken', name, value: null }).success).toBe(false);
  });
});
