import { describe, expect, it } from 'vitest';
import { applyOp, applyOps } from './ops';
import { node, sampleDocument } from './test-helpers';
import type { CanvasDocument, CanvasNode, Op } from './types';
import {
  isValidHandlerName,
  isValidPropName,
  parseDocument,
  validateDocument,
  type ValidationCode,
} from './validate';

const withNodes = (...nodes: CanvasNode[]): CanvasDocument => {
  const doc = sampleDocument();
  return { ...doc, nodes: { ...doc.nodes, ...Object.fromEntries(nodes.map((n) => [n.id, n])) } };
};

const codes = (doc: CanvasDocument): ValidationCode[] => validateDocument(doc).map((i) => i.code);

describe('validateDocument', () => {
  it('returns [] for a consistent document', () => {
    expect(validateDocument(sampleDocument())).toEqual([]);
  });

  it('returns [] for an empty document', () => {
    expect(
      validateDocument({ schemaVersion: 1, pages: {}, nodes: {}, components: {}, tokens: {} }),
    ).toEqual([]);
  });

  it('accepts a node reached from a component root', () => {
    const doc = withNodes(
      node('c_root'),
      node('inst', { kind: 'instance', component: { source: 'local', id: 'c1' } }),
    );
    doc.components = { c1: { id: 'c1', name: 'Card', root: 'c_root', props: [] } };
    doc.nodes['free'] = node('free', { layout: { mode: 'free' }, children: ['inst'] });
    expect(validateDocument(doc)).toEqual([]);
  });

  it('reports an orphan node', () => {
    expect(validateDocument(withNodes(node('lost')))).toEqual([
      { code: 'ORPHAN_NODE', path: ['nodes', 'lost'], message: expect.stringContaining('lost') },
    ]);
  });

  it('reports a node with two parents', () => {
    const doc = withNodes(node('free', { layout: { mode: 'free' }, children: ['caption'] }));
    expect(validateDocument(doc)).toEqual([
      {
        code: 'MULTIPLE_PARENTS',
        path: ['nodes', 'caption'],
        message: expect.stringContaining('2 times'),
      },
    ]);
  });

  it('reports a page root that is also a child as MULTIPLE_PARENTS', () => {
    expect(codes(withNodes(node('free', { children: ['root'] })))).toEqual(
      expect.arrayContaining(['MULTIPLE_PARENTS', 'CYCLE']),
    );
  });

  it('reports a detached cycle once as CYCLE, not as orphans', () => {
    const doc = withNodes(node('a', { children: ['b'] }), node('b', { children: ['a'] }));
    expect(validateDocument(doc)).toEqual([
      { code: 'CYCLE', path: ['nodes', 'b', 'children', 0], message: 'cycle: a → b → a' },
    ]);
  });

  it('reports a self-loop', () => {
    expect(codes(withNodes(node('free', { children: ['free'] })))).toEqual([
      'MULTIPLE_PARENTS',
      'CYCLE',
    ]);
  });

  it('reports a missing child id with its index', () => {
    expect(validateDocument(withNodes(node('free', { children: ['ghost'] })))).toEqual([
      {
        code: 'MISSING_CHILD',
        path: ['nodes', 'free', 'children', 0],
        message: expect.any(String),
      },
    ]);
  });

  it('reports a missing page root and a missing component root', () => {
    const doc = sampleDocument();
    doc.pages['p2'] = { id: 'p2', name: 'P2', route: '/p2', root: 'ghost' };
    doc.components = { c1: { id: 'c1', name: 'C', root: 'ghost2', props: [] } };
    expect(validateDocument(doc).map((i) => [i.code, i.path])).toEqual([
      ['MISSING_PAGE_ROOT', ['pages', 'p2', 'root']],
      ['MISSING_COMPONENT_ROOT', ['components', 'c1', 'root']],
    ]);
  });

  it('reports an instance without component and a missing local component', () => {
    const doc = withNodes(
      node('free', { children: ['i1', 'i2'] }),
      node('i1', { kind: 'instance' }),
      node('i2', { kind: 'instance', component: { source: 'local', id: 'c_nope' } }),
    );
    expect(validateDocument(doc).map((i) => [i.code, i.path])).toEqual([
      ['INSTANCE_WITHOUT_COMPONENT', ['nodes', 'i1', 'component']],
      ['MISSING_COMPONENT', ['nodes', 'i2', 'component', 'id']],
    ]);
  });

  it('reports every missing token reference with its path', () => {
    const doc = withNodes(
      node('free', {
        style: { color: { token: 'x' } },
        states: { hover: { background: { token: 'y' } } },
        props: { label: { token: 'z' } },
      }),
    );
    expect(validateDocument(doc).map((i) => [i.code, i.path])).toEqual([
      ['MISSING_TOKEN', ['nodes', 'free', 'style', 'color']],
      ['MISSING_TOKEN', ['nodes', 'free', 'states', 'hover', 'background']],
      ['MISSING_TOKEN', ['nodes', 'free', 'props', 'label']],
    ]);
  });

  it('reports a handler that is not a JS identifier', () => {
    const doc = withNodes(node('free', { events: { onClick: 'on-click', onHover: 'ok' } }));
    expect(validateDocument(doc).map((i) => [i.code, i.path])).toEqual([
      ['INVALID_EVENT_HANDLER', ['nodes', 'free', 'events', 'onClick']],
    ]);
  });

  it('reports keys that differ from ids', () => {
    const doc = sampleDocument();
    doc.nodes['free'] = node('other');
    doc.pages['page_home'] = { ...doc.pages['page_home']!, id: 'x' };
    expect(codes(doc)).toEqual(['ID_MISMATCH', 'ID_MISMATCH']);
  });
});

describe('isValidHandlerName', () => {
  it.each(['onCreate', '_x', '$y', 'a1'])('accepts %s', (name) => {
    expect(isValidHandlerName(name)).toBe(true);
  });

  it.each(['', '1a', 'on-click', 'a b', 'class', 'delete', 'undefined'])('rejects %j', (name) => {
    expect(isValidHandlerName(name)).toBe(false);
  });
});

describe('isValidPropName', () => {
  it.each(['title', 'background', '_x', 'childrenText'])('accepts %s', (name) => {
    expect(isValidPropName(name)).toBe(true);
  });

  it.each([
    '',
    'my-prop',
    'class',
    'key',
    'ref',
    'children',
    'className',
    'style',
    '__proto__',
    'constructor',
    'toString',
    'valueOf',
  ])('rejects %j', (name) => {
    expect(isValidPropName(name)).toBe(false);
  });

  it('rejects every Object.prototype member, so props.<name> never reads an inherited value', () => {
    const inherited = Object.getOwnPropertyNames(Object.prototype).filter((name) =>
      isValidPropName(name),
    );
    expect(inherited).toEqual([]);
  });
});

describe('parseDocument', () => {
  it('returns the document when schema and structure are valid', () => {
    const json: unknown = JSON.parse(JSON.stringify(sampleDocument()));
    expect(parseDocument(json)).toStrictEqual({ ok: true, doc: sampleDocument() });
  });

  it('returns schema issues with paths', () => {
    const json = JSON.parse(JSON.stringify(sampleDocument()));
    json.nodes.title.style.opacity = 2;
    json.pages.page_home.route = 'no-slash';
    const result = parseDocument(json);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues.map((i) => [i.code, i.path])).toEqual([
      ['SCHEMA', ['pages', 'page_home', 'route']],
      ['SCHEMA', ['nodes', 'title', 'style', 'opacity']],
    ]);
  });

  it('returns structural issues after a schema-valid parse', () => {
    const json = JSON.parse(JSON.stringify(withNodes(node('lost'))));
    expect(parseDocument(json)).toEqual({
      ok: false,
      issues: [{ code: 'ORPHAN_NODE', path: ['nodes', 'lost'], message: expect.any(String) }],
    });
  });

  it.each([null, undefined, 42, 'doc', [], {}])('rejects %j', (json) => {
    const result = parseDocument(json);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues.every((i) => i.code === 'SCHEMA')).toBe(true);
  });
});

describe('parseDocument normalization', () => {
  /** sampleDocument with empty containers the op engine never produces. */
  const withEmptyContainers = (): Record<string, unknown> => {
    const json = JSON.parse(JSON.stringify(sampleDocument()));
    Object.assign(json.nodes.caption, {
      meta: {},
      events: {},
      responsive: { tablet: {} },
      states: { hover: {} },
    });
    json.nodes.free.responsive = {};
    json.nodes.hero.responsive.mobile = {};
    json.nodes.hero.states.active = {};
    return json;
  };

  it('drops empty meta, events, responsive and states and their empty entries', () => {
    const result = parseDocument(withEmptyContainers());
    expect(result.ok).toBe(true);
    expect(result.ok && result.doc).toStrictEqual(sampleDocument());
  });

  it('keeps a document with no nodes as is', () => {
    const empty = { schemaVersion: 1, pages: {}, nodes: {}, components: {}, tokens: {} };
    expect(parseDocument(empty)).toStrictEqual({ ok: true, doc: empty });
  });

  // Each op writes into a container that was empty before normalization.
  const ops: Op[] = [
    { t: 'setMeta', id: 'caption', patch: { name: 'Caption' } },
    { t: 'setEvent', id: 'caption', event: 'onClick', handler: 'onCaption' },
    { t: 'setStyle', id: 'caption', bp: 'tablet', patch: { width: 10 } },
    { t: 'setStyle', id: 'caption', state: 'hover', patch: { opacity: 0.5 } },
    { t: 'setStyle', id: 'free', bp: 'mobile', patch: { height: 'hug' } },
    { t: 'setStyle', id: 'hero', bp: 'mobile', patch: { width: 20 } },
    { t: 'setStyle', id: 'hero', state: 'active', patch: { zIndex: 1 } },
  ];

  it.each(ops.map((op) => [`${op.t} ${JSON.stringify(op)}`, op] as const))(
    'a normalized document round-trips %s',
    (_name, op) => {
      const result = parseDocument(withEmptyContainers());
      if (!result.ok) throw new Error('expected a valid document');
      const { doc, inverse } = applyOp(result.doc, op);
      expect(applyOp(doc, inverse).doc).toStrictEqual(result.doc);
    },
  );

  it('the raw document would not round-trip, which is why parseDocument normalizes', () => {
    const raw = withEmptyContainers() as unknown as CanvasDocument;
    const { doc, inverses } = applyOps(raw, ops);
    expect(applyOps(doc, inverses).doc).not.toStrictEqual(raw);
  });
});

describe('parseDocument rejections', () => {
  it('rejects a null prop value with a SCHEMA issue at the props path', () => {
    const json = JSON.parse(JSON.stringify(sampleDocument()));
    json.nodes.cta.props.label = null;
    expect(parseDocument(json)).toEqual({
      ok: false,
      issues: [{ code: 'SCHEMA', path: ['nodes', 'cta', 'props'], message: expect.any(String) }],
    });
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects a node keyed %s', (name) => {
    const json = JSON.parse(
      `{"schemaVersion":1,"pages":{},"components":{},"tokens":{},` +
        `"nodes":{"${name}":${JSON.stringify(node(name))}}}`,
    );
    const result = parseDocument(json);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues.every((i) => i.code === 'SCHEMA')).toBe(true);
  });
});
