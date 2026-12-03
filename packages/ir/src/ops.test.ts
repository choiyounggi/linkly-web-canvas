import { describe, expect, it } from 'vitest';
import { OpError, type OpErrorCode } from './errors';
import { applyOp, applyOps } from './ops';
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

/** Applies op and its inverse; the result must equal the start document. */
const roundTrip = (doc: CanvasDocument, op: Op): CanvasDocument => {
  const { doc: next, inverse } = applyOp(doc, op);
  expect(validateDocument(next)).toEqual([]);
  expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  return next;
};

const children = (doc: CanvasDocument, id: string): string[] => doc.nodes[id]?.children ?? [];

const ROUND_TRIP_CASES: [string, Op][] = [
  ['insert a single node', { t: 'insert', parent: 'hero', index: 1, nodes: [node('new')] }],
  [
    'insert a subtree',
    {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [
        node('box', { children: ['box_a', 'box_b'] }),
        node('box_a', { kind: 'text', text: 'a', layout: { mode: 'none' } }),
        node('box_b', { children: ['box_b1'] }),
        node('box_b1'),
      ],
    },
  ],
  ['remove a leaf', { t: 'remove', id: 'caption' }],
  ['remove a subtree from the middle', { t: 'remove', id: 'hero' }],
  ['move to another parent', { t: 'move', id: 'title', parent: 'free', index: 0 }],
  [
    'setStyle base: change, add and delete keys',
    {
      t: 'setStyle',
      id: 'hero',
      patch: { width: 120, height: 'hug', background: null },
    },
  ],
  [
    'setStyle bp creates responsive.mobile',
    {
      t: 'setStyle',
      id: 'caption',
      bp: 'mobile',
      patch: { fontSize: 14 },
    },
  ],
  [
    'setStyle bp deletes the last key of responsive.tablet',
    {
      t: 'setStyle',
      id: 'hero',
      bp: 'tablet',
      patch: { width: null },
    },
  ],
  [
    'setStyle state with a token value',
    {
      t: 'setStyle',
      id: 'cta',
      state: 'focus',
      patch: { borderColor: { token: 'color.primary' } },
    },
  ],
  [
    'setStyle state deletes the last hover key',
    {
      t: 'setStyle',
      id: 'hero',
      state: 'hover',
      patch: { background: null },
    },
  ],
  [
    'setLayout',
    {
      t: 'setLayout',
      id: 'hero',
      layout: { mode: 'grid', columns: '1fr 1fr', rowGap: 8, columnGap: { token: 'space.4' } },
    },
  ],
  ['setText change', { t: 'setText', id: 'title', text: 'Bye' }],
  ['setText remove', { t: 'setText', id: 'title', text: null }],
  [
    'setProps change, add, delete',
    {
      t: 'setProps',
      id: 'cta',
      patch: { label: 'Go', size: 'lg', variant: null },
    },
  ],
  [
    'setEvent add to a node without events',
    {
      t: 'setEvent',
      id: 'cta',
      event: 'onClick',
      handler: 'onCreate',
    },
  ],
  ['setEvent replace', { t: 'setEvent', id: 'title', event: 'onClick', handler: 'onOther' }],
  [
    'setEvent delete the last handler',
    {
      t: 'setEvent',
      id: 'title',
      event: 'onClick',
      handler: null,
    },
  ],
  [
    'setMeta add to a node without meta',
    {
      t: 'setMeta',
      id: 'caption',
      patch: { locked: true, name: 'Caption' },
    },
  ],
  ['setMeta delete the last key', { t: 'setMeta', id: 'hero', patch: { name: null } }],
  [
    'setToken change value',
    {
      t: 'setToken',
      name: 'color.primary',
      value: { type: 'color', value: '#000' },
    },
  ],
  [
    'setToken add',
    { t: 'setToken', name: 'radius.md', value: { type: 'number', value: 8, unit: 'px' } },
  ],
  ['setToken delete an unused token', { t: 'setToken', name: 'font.body', value: null }],
  [
    'addPage',
    {
      t: 'addPage',
      page: { id: 'page_about', name: 'About', route: '/about', root: 'about_root' },
      nodes: [
        node('about_root', { children: ['about_text'] }),
        node('about_text', { kind: 'text' }),
      ],
    },
  ],
  ['removePage', { t: 'removePage', id: 'page_home' }],
];

describe('applyOp round trips (op, then inverse, equals the start)', () => {
  it.each(ROUND_TRIP_CASES)('%s', (_name, op) => {
    const doc = sampleDocument();
    const next = roundTrip(doc, op);
    expect(next).not.toBe(doc);
  });

  it('insert puts the root at index and adds every subtree node', () => {
    const { doc } = applyOp(sampleDocument(), ROUND_TRIP_CASES[1]?.[1] as Op);
    expect(children(doc, 'root')).toEqual(['box', 'hero', 'free', 'caption']);
    expect(Object.keys(doc.nodes)).toEqual(
      expect.arrayContaining(['box', 'box_a', 'box_b', 'box_b1']),
    );
  });

  it('remove drops the whole subtree and its inverse restores the original index', () => {
    const { doc, inverse } = applyOp(sampleDocument(), { t: 'remove', id: 'hero' });
    expect(Object.keys(doc.nodes).sort()).toEqual(['caption', 'free', 'root']);
    expect(inverse).toMatchObject({ t: 'insert', parent: 'root', index: 0 });
    expect((inverse as Extract<Op, { t: 'insert' }>).nodes.map((n) => n.id)).toEqual([
      'hero',
      'title',
      'cta',
    ]);
  });

  it('removePage drops the page and its tree, keeping tokens', () => {
    const { doc } = applyOp(sampleDocument(), { t: 'removePage', id: 'page_home' });
    expect(doc.pages).toEqual({});
    expect(doc.nodes).toEqual({});
    expect(Object.keys(doc.tokens)).toHaveLength(3);
  });

  it('setStyle inverse lists previous values and null for keys that did not exist', () => {
    const { inverse } = applyOp(sampleDocument(), ROUND_TRIP_CASES[5]?.[1] as Op);
    expect(inverse).toStrictEqual({
      t: 'setStyle',
      id: 'hero',
      patch: { width: 'fill', height: null, background: '#fff' },
    });
  });
});

describe('applyOps', () => {
  const ops: Op[] = [
    { t: 'insert', parent: 'free', index: 0, nodes: [node('x')] },
    { t: 'move', id: 'x', parent: 'hero', index: 2 },
    { t: 'setStyle', id: 'x', patch: { x: 10 } },
    { t: 'remove', id: 'caption' },
  ];

  it('returns inverses already reversed, so applyOps(result, inverses) restores the start', () => {
    const start = sampleDocument();
    const { doc, inverses } = applyOps(start, ops);
    expect(inverses.map((op) => op.t)).toEqual(['insert', 'setStyle', 'move', 'remove']);
    expect(applyOps(doc, inverses).doc).toStrictEqual(start);
  });

  it('throws on the first failing op and leaves the input alone', () => {
    const start = deepFreeze(sampleDocument());
    expectOpError(
      () => applyOps(start, [...ops, { t: 'remove', id: 'caption' }]),
      'NODE_NOT_FOUND',
    );
    expect(start).toStrictEqual(sampleDocument());
  });

  it('an empty op list returns the same document and no inverses', () => {
    const start = sampleDocument();
    const result = applyOps(start, []);
    expect(result.doc).toBe(start);
    expect(result.inverses).toEqual([]);
  });
});

describe('applyOp errors', () => {
  const doc = sampleDocument();

  it.each<[string, Op, OpErrorCode]>([
    [
      'insert under a missing parent',
      { t: 'insert', parent: 'nope', index: 0, nodes: [node('a')] },
      'PARENT_NOT_FOUND',
    ],
    [
      'move under a missing parent',
      { t: 'move', id: 'title', parent: 'nope', index: 0 },
      'PARENT_NOT_FOUND',
    ],
    ['move under itself', { t: 'move', id: 'hero', parent: 'hero', index: 0 }, 'CYCLE'],
    [
      'move under its own descendant',
      { t: 'move', id: 'hero', parent: 'title', index: 0 },
      'CYCLE',
    ],
    ['remove a page root', { t: 'remove', id: 'root' }, 'ROOT_REMOVAL'],
    ['move a page root', { t: 'move', id: 'root', parent: 'free', index: 0 }, 'INVALID_OP'],
    [
      'insert an existing id',
      { t: 'insert', parent: 'free', index: 0, nodes: [node('title')] },
      'DUPLICATE_ID',
    ],
    [
      'insert the same id twice in one subtree',
      {
        t: 'insert',
        parent: 'free',
        index: 0,
        nodes: [node('a', { children: ['b'] }), node('b'), node('b')],
      },
      'DUPLICATE_ID',
    ],
    [
      'insert past the end',
      { t: 'insert', parent: 'hero', index: 3, nodes: [node('a')] },
      'INDEX_OUT_OF_RANGE',
    ],
    [
      'insert at -1',
      { t: 'insert', parent: 'hero', index: -1, nodes: [node('a')] },
      'INDEX_OUT_OF_RANGE',
    ],
    [
      'move past the end of another parent',
      { t: 'move', id: 'title', parent: 'root', index: 4 },
      'INDEX_OUT_OF_RANGE',
    ],
    [
      'move past the end of its own parent',
      { t: 'move', id: 'title', parent: 'hero', index: 2 },
      'INDEX_OUT_OF_RANGE',
    ],
    [
      'delete a token in use',
      { t: 'setToken', name: 'color.primary', value: null },
      'TOKEN_IN_USE',
    ],
    ['delete a missing token', { t: 'setToken', name: 'nope', value: null }, 'TOKEN_NOT_FOUND'],
    [
      'setStyle with bp and state',
      { t: 'setStyle', id: 'hero', bp: 'tablet', state: 'hover', patch: {} },
      'INVALID_OP',
    ],
    [
      'setStyle with a missing token',
      { t: 'setStyle', id: 'hero', patch: { color: { token: 'nope' } } },
      'TOKEN_NOT_FOUND',
    ],
    [
      'setLayout with a missing token',
      {
        t: 'setLayout',
        id: 'hero',
        layout: { mode: 'grid', columns: '1fr', rowGap: { token: 'nope' }, columnGap: 0 },
      },
      'TOKEN_NOT_FOUND',
    ],
    [
      'setProps with a missing token',
      { t: 'setProps', id: 'cta', patch: { label: { token: 'nope' } } },
      'TOKEN_NOT_FOUND',
    ],
    [
      'insert a node with a missing token',
      {
        t: 'insert',
        parent: 'free',
        index: 0,
        nodes: [node('a', { style: { color: { token: 'nope' } } })],
      },
      'TOKEN_NOT_FOUND',
    ],
    [
      'setStyle on a missing node',
      { t: 'setStyle', id: 'nope', patch: { x: 1 } },
      'NODE_NOT_FOUND',
    ],
    ['remove a missing node', { t: 'remove', id: 'nope' }, 'NODE_NOT_FOUND'],
    ['setText on a frame', { t: 'setText', id: 'hero', text: 'x' }, 'INVALID_OP'],
    [
      'setEvent with a non-identifier handler',
      { t: 'setEvent', id: 'hero', event: 'onClick', handler: 'do it' },
      'INVALID_OP',
    ],
    [
      'setEvent with a reserved word',
      { t: 'setEvent', id: 'hero', event: 'onClick', handler: 'delete' },
      'INVALID_OP',
    ],
    [
      'insert an instance without component',
      { t: 'insert', parent: 'free', index: 0, nodes: [node('a', { kind: 'instance' })] },
      'INVALID_OP',
    ],
    [
      'insert an instance of a missing local component',
      {
        t: 'insert',
        parent: 'free',
        index: 0,
        nodes: [node('a', { kind: 'instance', component: { source: 'local', id: 'c_nope' } })],
      },
      'INVALID_OP',
    ],
    [
      'insert a subtree whose child is missing',
      { t: 'insert', parent: 'free', index: 0, nodes: [node('a', { children: ['b'] })] },
      'INVALID_OP',
    ],
    [
      'insert a subtree that adopts an existing node',
      { t: 'insert', parent: 'free', index: 0, nodes: [node('a', { children: ['title'] })] },
      'INVALID_OP',
    ],
    [
      'insert nodes that are not under the first one',
      { t: 'insert', parent: 'free', index: 0, nodes: [node('a'), node('b')] },
      'INVALID_OP',
    ],
    [
      'insert with an empty node list',
      { t: 'insert', parent: 'free', index: 0, nodes: [] },
      'INVALID_OP',
    ],
    [
      'insert with a fractional index',
      { t: 'insert', parent: 'free', index: 0.5, nodes: [node('a')] },
      'INVALID_OP',
    ],
    ['an unknown op type', { t: 'explode' } as unknown as Op, 'INVALID_OP'],
    [
      'addPage with an existing page id',
      {
        t: 'addPage',
        page: { id: 'page_home', name: 'x', route: '/x', root: 'r2' },
        nodes: [node('r2')],
      },
      'DUPLICATE_ID',
    ],
    [
      'addPage whose first node is not the page root',
      { t: 'addPage', page: { id: 'p2', name: 'x', route: '/x', root: 'r2' }, nodes: [node('r3')] },
      'INVALID_OP',
    ],
    [
      'addPage reusing a node id',
      {
        t: 'addPage',
        page: { id: 'p2', name: 'x', route: '/x', root: 'hero' },
        nodes: [node('hero')],
      },
      'DUPLICATE_ID',
    ],
    ['removePage of a missing page', { t: 'removePage', id: 'nope' }, 'INVALID_OP'],
  ])('%s → %s', (_name, op, code) => {
    expectOpError(() => applyOp(doc, op), code);
    expect(doc).toStrictEqual(sampleDocument());
  });

  it('OpError messages name the code', () => {
    expect(() => applyOp(doc, { t: 'remove', id: 'root' })).toThrow(/^ROOT_REMOVAL: /);
  });
});

describe('applyOp boundaries', () => {
  it('inserts into an empty document page root (no children yet)', () => {
    const empty: CanvasDocument = {
      schemaVersion: 1,
      pages: { p: { id: 'p', name: 'P', route: '/', root: 'r' } },
      nodes: { r: node('r') },
      components: {},
      tokens: {},
    };
    const next = roundTrip(empty, { t: 'insert', parent: 'r', index: 0, nodes: [node('a')] });
    expect(children(next, 'r')).toEqual(['a']);
  });

  it('a document with no pages accepts addPage and token ops', () => {
    const blank: CanvasDocument = {
      schemaVersion: 1,
      pages: {},
      nodes: {},
      components: {},
      tokens: {},
    };
    expect(validateDocument(blank)).toEqual([]);
    roundTrip(blank, {
      t: 'setToken',
      name: 'space.1',
      value: { type: 'number', value: 4, unit: 'px' },
    });
    const next = roundTrip(blank, {
      t: 'addPage',
      page: { id: 'p', name: 'P', route: '/', root: 'r' },
      nodes: [node('r')],
    });
    expect(Object.keys(next.pages)).toEqual(['p']);
  });

  it('inserts into a node with 0 children at index 0', () => {
    const next = roundTrip(sampleDocument(), {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [node('a')],
    });
    expect(children(next, 'free')).toEqual(['a']);
  });

  it('inserts at the last position (index = children.length)', () => {
    const next = roundTrip(sampleDocument(), {
      t: 'insert',
      parent: 'root',
      index: 3,
      nodes: [node('a')],
    });
    expect(children(next, 'root')).toEqual(['hero', 'free', 'caption', 'a']);
  });

  it('moves forward within the same parent (index counts after removal)', () => {
    const next = roundTrip(sampleDocument(), { t: 'move', id: 'hero', parent: 'root', index: 2 });
    expect(children(next, 'root')).toEqual(['free', 'caption', 'hero']);
  });

  it('moves backward within the same parent', () => {
    const next = roundTrip(sampleDocument(), {
      t: 'move',
      id: 'caption',
      parent: 'root',
      index: 0,
    });
    expect(children(next, 'root')).toEqual(['caption', 'hero', 'free']);
  });

  it('moving to the same place keeps the order', () => {
    const next = roundTrip(sampleDocument(), { t: 'move', id: 'free', parent: 'root', index: 1 });
    expect(children(next, 'root')).toEqual(['hero', 'free', 'caption']);
  });

  it.each([{}, { bp: 'mobile' as const }, { state: 'active' as const }])(
    'setStyle with an empty patch (%o) returns the same document',
    (scope) => {
      const doc = sampleDocument();
      const { doc: next, inverse } = applyOp(doc, {
        t: 'setStyle',
        id: 'caption',
        ...scope,
        patch: {},
      });
      expect(next).toBe(doc);
      expect(inverse).toStrictEqual({ t: 'setStyle', id: 'caption', ...scope, patch: {} });
    },
  );

  it('ids that are Object.prototype keys are treated as missing', () => {
    expectOpError(
      () => applyOp(sampleDocument(), { t: 'remove', id: 'constructor' }),
      'NODE_NOT_FOUND',
    );
    expectOpError(
      () =>
        applyOp(sampleDocument(), {
          t: 'insert',
          parent: 'toString',
          index: 0,
          nodes: [node('a')],
        }),
      'PARENT_NOT_FOUND',
    );
  });
});

describe('applyOp immutability and structural sharing', () => {
  it.each(ROUND_TRIP_CASES)('%s works on a deeply frozen document', (_name, op) => {
    const frozen = deepFreeze(sampleDocument());
    const { doc, inverse } = applyOp(frozen, op);
    expect(frozen).toStrictEqual(sampleDocument());
    expect(applyOp(deepFreeze(doc), inverse).doc).toStrictEqual(frozen);
  });

  it.each(ROUND_TRIP_CASES)('%s keeps the identity of nodes it does not change', (_name, op) => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next } = applyOp(doc, op);
    const changed = Object.keys(next.nodes).filter((id) => next.nodes[id] !== doc.nodes[id]);
    const unchanged = Object.keys(doc.nodes).filter(
      (id) => id in next.nodes && !changed.includes(id),
    );
    // Only the nodes the op names (target, old/new parent, inserted) may be new objects.
    const touched = new Set(
      [
        'id' in op ? op.id : undefined,
        'parent' in op ? op.parent : undefined,
        op.t === 'move' || op.t === 'remove' ? (op.t === 'move' ? 'hero' : 'root') : undefined,
        ...(op.t === 'insert' || op.t === 'addPage' ? op.nodes.map((n) => n.id) : []),
      ].filter((id): id is string => id !== undefined),
    );
    for (const id of changed) expect(touched).toContain(id);
    for (const id of unchanged) expect(next.nodes[id]).toBe(doc.nodes[id]);
  });

  it('token-only ops share the whole nodes map', () => {
    const doc = sampleDocument();
    const { doc: next } = applyOp(doc, {
      t: 'setToken',
      name: 'x',
      value: { type: 'string', value: 'y' },
    });
    expect(next.nodes).toBe(doc.nodes);
    expect(next.pages).toBe(doc.pages);
  });
});

describe('applyOp prop values', () => {
  it('rejects undefined as a prop value (documents are JSON)', () => {
    expectOpError(
      () => applyOp(sampleDocument(), { t: 'setProps', id: 'cta', patch: { label: undefined } }),
      'INVALID_OP',
    );
  });

  it('keeps null-free JSON values such as arrays and objects', () => {
    roundTrip(sampleDocument(), {
      t: 'setProps',
      id: 'cta',
      patch: { items: [1, { a: 'b' }], label: '' },
    });
  });
});

describe('applyOp reserved names', () => {
  /** An object with `key` as an own property, even for `__proto__`. */
  const own = (key: string, value: unknown): Record<string, unknown> =>
    JSON.parse(`{${JSON.stringify(key)}:${JSON.stringify(value)}}`) as Record<string, unknown>;

  describe.each(['__proto__', 'constructor', 'prototype'])('%s', (name) => {
    it.each<[string, Op]>([
      [
        'insert a node with that id',
        { t: 'insert', parent: 'free', index: 0, nodes: [node(name)] },
      ],
      [
        'insert a node with that props key',
        { t: 'insert', parent: 'free', index: 0, nodes: [node('a', { props: own(name, 1) })] },
      ],
      ['setProps with that key', { t: 'setProps', id: 'cta', patch: own(name, 'x') }],
      ['setEvent with that event name', { t: 'setEvent', id: 'cta', event: name, handler: 'onGo' }],
      ['setToken with that name', { t: 'setToken', name, value: { type: 'string', value: 'x' } }],
      [
        'addPage with that page id',
        { t: 'addPage', page: { id: name, name: 'P', route: '/p', root: 'r' }, nodes: [node('r')] },
      ],
    ])('%s → INVALID_OP', (_name, op) => {
      const doc = deepFreeze(sampleDocument());
      expectOpError(() => applyOp(doc, op), 'INVALID_OP');
      expect(Object.getPrototypeOf(doc.nodes)).toBe(Object.prototype);
    });
  });
});
