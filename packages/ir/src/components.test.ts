import { describe, expect, it } from 'vitest';
import { findInstances, resolveInstance } from './components';
import { OpError } from './errors';
import { applyOp, applyOps } from './ops';
import { componentDefSchema, documentSchema, opSchema } from './schema';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, CanvasNode, ComponentDef, Op } from './types';
import { parseDocument, validateDocument } from './validate';

// Not in the ES2023 lib this package compiles against; available in Node and browsers.
declare const structuredClone: <T>(value: T) => T;
declare const performance: { now(): number };

/**
 * Component `card`: card_root (stack, background) ─┬─ card_title (text 'Title')
 *                                                  ├─ card_body (text 'Body')
 *                                                  └─ card_btn (element, props.label)
 * exposing title → card_title.text, bg → card_root.style.background,
 * label → card_btn.props.label.
 */
const CARD: ComponentDef = {
  id: 'card',
  name: 'Card',
  root: 'card_root',
  props: [
    { name: 'title', target: { node: 'card_title', field: 'text' } },
    { name: 'bg', target: { node: 'card_root', field: 'style.background' } },
    { name: 'label', target: { node: 'card_btn', field: 'props.label' } },
  ],
};
const cardNodes = (): CanvasNode[] => [
  node('card_root', {
    style: { background: '#fff', width: 200 },
    children: ['card_title', 'card_body', 'card_btn'],
  }),
  node('card_title', { kind: 'text', text: 'Title', layout: { mode: 'none' } }),
  node('card_body', { kind: 'text', text: 'Body', layout: { mode: 'none' } }),
  node('card_btn', { kind: 'element', tag: 'button', props: { label: 'Go' } }),
];
const addCard: Op = { t: 'addComponent', component: CARD, nodes: cardNodes() };

const instance = (id: string, component: string, extra: Partial<CanvasNode> = {}): CanvasNode =>
  node(id, {
    kind: 'instance',
    component: { source: 'local', id: component },
    layout: { mode: 'none' },
    ...extra,
  });

/** sampleDocument + component card + one card instance `inst` in the free frame. */
function withCard(): CanvasDocument {
  return applyOps(sampleDocument(), [
    addCard,
    {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [instance('inst', 'card', { style: { x: 10, y: 20 } })],
    },
  ]).doc;
}

/** A plain component `id` whose root is `${id}_root` with no children. */
const plain = (id: string, name: string): Op => ({
  t: 'addComponent',
  component: { id, name, root: `${id}_root`, props: [] },
  nodes: [node(`${id}_root`)],
});

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error.code;
    throw error;
  }
  return undefined;
};

describe('component schemas and old documents', () => {
  it('reads a stored document whose components have no props, filling in []', () => {
    const stored = JSON.parse(JSON.stringify(withCard())) as {
      components: Record<string, Record<string, unknown>>;
    };
    delete stored.components['card']?.['props'];
    expect(stored.components['card']).not.toHaveProperty('props');
    const parsed = parseDocument(stored);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    expect(parsed.doc.components['card']).toEqual({
      id: 'card',
      name: 'Card',
      root: 'card_root',
      props: [],
    });
    expect(documentSchema.parse(stored).components['card']?.props).toEqual([]);
  });

  it('still requires props in an addComponent op (the server stores ops as sent)', () => {
    const noProps: Partial<ComponentDef> = { ...CARD };
    delete noProps.props;
    expect(componentDefSchema.safeParse(noProps).success).toBe(false);
    expect(
      codeOf(() =>
        applyOp(sampleDocument(), {
          t: 'addComponent',
          component: noProps as ComponentDef,
          nodes: cardNodes(),
        }),
      ),
    ).toBe('INVALID_OP');
  });

  it.each([
    ['empty props name', 'props.'],
    ['reserved props name', 'props.__proto__'],
    ['unknown style key', 'style.margin'],
    ['unknown field', 'children'],
  ])('rejects a prop field that is an %s', (_label, field) => {
    const op = {
      t: 'setComponent',
      id: 'card',
      patch: { props: [{ name: 'x', target: { node: 'card_root', field } }] },
    };
    expect(opSchema.safeParse(op).success).toBe(false);
  });

  it('accepts one op of each new kind', () => {
    for (const op of [
      addCard,
      { t: 'removeComponent', id: 'card' },
      { t: 'setComponent', id: 'card', patch: {} },
      { t: 'setComponent', id: 'card', patch: { name: 'X', props: [] } },
    ]) {
      expect(opSchema.safeParse(op).success).toBe(true);
    }
  });
});

describe('addComponent / removeComponent', () => {
  it('adds the definition and its tree; the inverse gives the document back', () => {
    const start = deepFreeze(sampleDocument());
    const { doc, inverse } = applyOp(start, addCard);
    expect(doc.components['card']).toEqual(CARD);
    expect(doc.nodes['card_title']?.text).toBe('Title');
    expect(validateDocument(doc)).toEqual([]);
    expect(inverse).toEqual({ t: 'removeComponent', id: 'card' });
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it('removeComponent removes the tree and its inverse restores it', () => {
    const start = deepFreeze(applyOp(sampleDocument(), addCard).doc);
    const { doc, inverse } = applyOp(start, { t: 'removeComponent', id: 'card' });
    expect(doc.components).toEqual({});
    expect(Object.keys(doc.nodes).some((id) => id.startsWith('card'))).toBe(false);
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it.each<[string, Op, string]>([
    ['a component id that exists', { ...addCard }, 'DUPLICATE_ID'],
    [
      'nodes[0] that is not the root',
      { t: 'addComponent', component: { ...CARD, id: 'c2', root: 'x_root' }, nodes: [node('y')] },
      'INVALID_OP',
    ],
    [
      'a prop whose target is outside the tree',
      {
        t: 'addComponent',
        component: {
          id: 'c2',
          name: 'C2',
          root: 'c2_root',
          props: [{ name: 'a', target: { node: 'card_title', field: 'text' } }],
        },
        nodes: [node('c2_root')],
      },
      'INVALID_OP',
    ],
    [
      'a tree holding its own instance',
      {
        t: 'addComponent',
        component: { id: 'self', name: 'Self', root: 'self_root', props: [] },
        nodes: [node('self_root', { children: ['self_inst'] }), instance('self_inst', 'self')],
      },
      'COMPONENT_CYCLE',
    ],
  ])('addComponent rejects %s', (_label, op, code) => {
    const doc = deepFreeze(applyOp(sampleDocument(), addCard).doc);
    expect(codeOf(() => applyOp(doc, op))).toBe(code);
  });

  it('removeComponent of a used component fails with COMPONENT_IN_USE naming at most 5 instances', () => {
    let doc = withCard();
    for (let i = 1; i <= 6; i++) {
      doc = applyOp(doc, {
        t: 'insert',
        parent: 'root',
        index: 0,
        nodes: [instance(`more${i}`, 'card')],
      }).doc;
    }
    const error = (() => {
      try {
        applyOp(doc, { t: 'removeComponent', id: 'card' });
      } catch (e) {
        return e as OpError;
      }
      return undefined;
    })();
    expect(error?.code).toBe('COMPONENT_IN_USE');
    expect(error?.message).toContain('more6, more5, more4, more3, more2 and 2 more');
    expect(error?.message).not.toMatch(/\binst\b/);
  });

  it('removeComponent of a missing component is INVALID_OP', () => {
    expect(codeOf(() => applyOp(sampleDocument(), { t: 'removeComponent', id: 'nope' }))).toBe(
      'INVALID_OP',
    );
  });
});

describe('setComponent', () => {
  it('changes name and props; the inverse restores both', () => {
    const start = deepFreeze(withCard());
    const props = [{ name: 'body', target: { node: 'card_body', field: 'text' as const } }];
    const { doc, inverse } = applyOp(start, {
      t: 'setComponent',
      id: 'card',
      patch: { name: 'Tile', props },
    });
    expect(doc.components['card']).toEqual({ ...CARD, name: 'Tile', props });
    expect(inverse).toEqual({
      t: 'setComponent',
      id: 'card',
      patch: { name: 'Card', props: CARD.props },
    });
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it('an empty patch (or the same values) returns the document itself', () => {
    const start = withCard();
    expect(applyOp(start, { t: 'setComponent', id: 'card', patch: {} }).doc).toBe(start);
    expect(applyOp(start, { t: 'setComponent', id: 'card', patch: { name: 'Card' } }).doc).toBe(
      start,
    );
  });

  it.each<[string, unknown[]]>([
    ['a target outside the component', [{ name: 'a', target: { node: 'title', field: 'text' } }]],
    [
      'text on a node that is not text',
      [{ name: 'a', target: { node: 'card_root', field: 'text' } }],
    ],
    ['a missing target node', [{ name: 'a', target: { node: 'ghost', field: 'props.x' } }]],
    [
      'a name that is not an identifier',
      [{ name: 'my-prop', target: { node: 'card_root', field: 'props.x' } }],
    ],
    [
      'a reserved word as name',
      [{ name: 'class', target: { node: 'card_root', field: 'props.x' } }],
    ],
    [
      'an Object.prototype member as name',
      [{ name: 'toString', target: { node: 'card_root', field: 'props.x' } }],
    ],
    ['a React-reserved name', [{ name: 'key', target: { node: 'card_root', field: 'props.x' } }]],
    [
      'the same name twice',
      [
        { name: 'a', target: { node: 'card_root', field: 'props.x' } },
        { name: 'a', target: { node: 'card_root', field: 'props.y' } },
      ],
    ],
    [
      'two props on one target',
      [
        { name: 'a', target: { node: 'card_root', field: 'props.x' } },
        { name: 'b', target: { node: 'card_root', field: 'props.x' } },
      ],
    ],
  ])('rejects %s with INVALID_OP', (_label, props) => {
    const doc = deepFreeze(withCard());
    const op = { t: 'setComponent', id: 'card', patch: { props } } as Op;
    expect(codeOf(() => applyOp(doc, op))).toBe('INVALID_OP');
  });

  it('rejects a missing component with INVALID_OP', () => {
    expect(
      codeOf(() => applyOp(withCard(), { t: 'setComponent', id: 'x', patch: { name: 'X' } })),
    ).toBe('INVALID_OP');
  });
});

describe('component cycles', () => {
  it('insert of an instance of C into C is COMPONENT_CYCLE', () => {
    const doc = deepFreeze(withCard());
    const op: Op = { t: 'insert', parent: 'card_root', index: 0, nodes: [instance('x', 'card')] };
    expect(codeOf(() => applyOp(doc, op))).toBe('COMPONENT_CYCLE');
  });

  it('an indirect cycle through another component is COMPONENT_CYCLE', () => {
    // a holds an instance of b; putting an instance of a into b closes a → b → a.
    const doc = deepFreeze(
      applyOps(sampleDocument(), [
        plain('a', 'A'),
        plain('b', 'B'),
        { t: 'insert', parent: 'a_root', index: 0, nodes: [instance('b_in_a', 'b')] },
      ]).doc,
    );
    const nested: Op = {
      t: 'insert',
      parent: 'b_root',
      index: 0,
      nodes: [node('wrap', { children: ['a_in_b'] }), instance('a_in_b', 'a')],
    };
    expect(codeOf(() => applyOp(doc, nested))).toBe('COMPONENT_CYCLE');
  });

  it('move of an instance into its own component is COMPONENT_CYCLE; into another one is fine', () => {
    const doc = deepFreeze(applyOp(withCard(), plain('other', 'Other')).doc);
    const intoCard: Op = { t: 'move', id: 'inst', parent: 'card_root', index: 0 };
    expect(codeOf(() => applyOp(doc, intoCard))).toBe('COMPONENT_CYCLE');
    const intoOther = applyOp(doc, { t: 'move', id: 'inst', parent: 'other_root', index: 0 });
    expect(validateDocument(intoOther.doc)).toEqual([]);
    expect(findInstances(intoOther.doc, 'card')).toEqual(['inst']);
  });
});

describe('prop targets stay inside their component', () => {
  it('remove of a prop target is PROP_TARGET_IN_USE until setComponent drops the prop', () => {
    const doc = deepFreeze(withCard());
    expect(codeOf(() => applyOp(doc, { t: 'remove', id: 'card_title' }))).toBe(
      'PROP_TARGET_IN_USE',
    );
    const ops: Op[] = [
      { t: 'setComponent', id: 'card', patch: { props: CARD.props.slice(1) } },
      { t: 'remove', id: 'card_title' },
    ];
    const { doc: next, inverses } = applyOps(doc, ops);
    expect(next.nodes['card_title']).toBeUndefined();
    expect(applyOps(next, inverses).doc).toStrictEqual(doc);
  });

  it('move of a prop target out of the component is PROP_TARGET_IN_USE; inside it is fine', () => {
    const doc = deepFreeze(withCard());
    expect(
      codeOf(() => applyOp(doc, { t: 'move', id: 'card_btn', parent: 'root', index: 0 })),
    ).toBe('PROP_TARGET_IN_USE');
    const inside = applyOp(doc, { t: 'move', id: 'card_btn', parent: 'card_root', index: 0 });
    expect(inside.doc.nodes['card_root']?.children[0]).toBe('card_btn');
  });
});

describe('validateDocument and components', () => {
  it('a document with a component, its instances and overrides has no issues', () => {
    const doc = applyOp(withCard(), { t: 'setProps', id: 'inst', patch: { title: 'Hi' } }).doc;
    expect(validateDocument(doc)).toEqual([]);
  });

  it('reports a cycle as COMPONENT_CYCLE (direct and through another component)', () => {
    const doc = withCard();
    doc.nodes['card_root'] = { ...(doc.nodes['card_root'] as CanvasNode), children: ['loop'] };
    doc.nodes['loop'] = instance('loop', 'card');
    for (const id of ['card_title', 'card_body', 'card_btn']) delete doc.nodes[id];
    doc.components['card'] = { ...CARD, props: [] };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['COMPONENT_CYCLE', ['components', 'card']],
    ]);
    expect(parseDocument(JSON.parse(JSON.stringify(doc))).ok).toBe(false);
  });

  it('reports an override the component does not expose as UNKNOWN_INSTANCE_PROP', () => {
    // Ops refuse to build this, so damage the document by hand.
    const doc = withCard();
    doc.nodes['inst'] = { ...(doc.nodes['inst'] as CanvasNode), props: { ghost: 1 } };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['UNKNOWN_INSTANCE_PROP', ['nodes', 'inst', 'props', 'ghost']],
    ]);
  });

  it('reports a prop named after an Object.prototype member as INVALID_COMPONENT_PROP', () => {
    const doc = withCard();
    doc.components['card'] = {
      ...CARD,
      props: [
        ...CARD.props,
        { name: 'constructor', target: { node: 'card_root', field: 'props.z' } },
      ],
    };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['INVALID_COMPONENT_PROP', ['components', 'card', 'props', 3]],
    ]);
  });

  it('reports a prop whose target left the tree as INVALID_COMPONENT_PROP', () => {
    const doc = withCard();
    doc.components['card'] = {
      ...CARD,
      props: [...CARD.props, { name: 'gone', target: { node: 'title', field: 'text' } }],
    };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['INVALID_COMPONENT_PROP', ['components', 'card', 'props', 3]],
    ]);
  });
});

describe('findInstances', () => {
  it('lists instances in document order: pages, then component trees', () => {
    const doc = applyOps(withCard(), [
      plain('other', 'Other'),
      { t: 'insert', parent: 'other_root', index: 0, nodes: [instance('in_other', 'card')] },
      { t: 'insert', parent: 'root', index: 0, nodes: [instance('first', 'card')] },
    ]).doc;
    expect(findInstances(doc, 'card')).toEqual(['first', 'inst', 'in_other']);
  });

  it('is empty for an unused or unknown component', () => {
    expect(findInstances(applyOp(sampleDocument(), addCard).doc, 'card')).toEqual([]);
    expect(findInstances(sampleDocument(), 'nope')).toEqual([]);
  });
});

describe('resolveInstance', () => {
  it('applies only the overridden values; the rest follow the component', () => {
    let doc = applyOp(withCard(), {
      t: 'setProps',
      id: 'inst',
      patch: { title: 'X', label: { bind: 'row.cta' } },
    }).doc;
    let resolved = resolveInstance(doc, 'inst');
    expect(resolved.root).toBe('card_root');
    expect(Object.keys(resolved.nodes).sort()).toEqual([
      'card_body',
      'card_btn',
      'card_root',
      'card_title',
    ]);
    expect(resolved.nodes['card_title']?.text).toBe('X');
    expect(resolved.nodes['card_btn']?.props['label']).toEqual({ bind: 'row.cta' });
    expect(resolved.nodes['card_root']?.style.background).toBe('#fff');
    // Untouched nodes are the document's own objects.
    expect(resolved.nodes['card_body']).toBe(doc.nodes['card_body']);

    doc = applyOps(doc, [
      { t: 'setStyle', id: 'card_root', patch: { background: '#000' } },
      { t: 'setText', id: 'card_title', text: 'New title' },
    ]).doc;
    resolved = resolveInstance(doc, 'inst');
    expect(resolved.nodes['card_root']?.style.background).toBe('#000');
    expect(resolved.nodes['card_title']?.text).toBe('X');
  });

  it('ignores an override that does not fit its target and does not change the document', () => {
    const doc = deepFreeze(
      applyOp(withCard(), { t: 'setProps', id: 'inst', patch: { title: 5, bg: { nope: 1 } } }).doc,
    );
    const resolved = resolveInstance(doc, 'inst');
    expect(resolved.nodes['card_title']?.text).toBe('Title');
    expect(resolved.nodes['card_root']?.style.background).toBe('#fff');
  });

  it('a style override replaces the style value', () => {
    const doc = applyOp(withCard(), { t: 'setProps', id: 'inst', patch: { bg: '#f00' } }).doc;
    expect(resolveInstance(doc, 'inst').nodes['card_root']?.style).toEqual({
      background: '#f00',
      width: 200,
    });
  });

  it.each([
    ['a missing node', 'ghost', 'NODE_NOT_FOUND'],
    ['a frame', 'root', 'INVALID_OP'],
    ['a pack instance', 'cta', 'INVALID_OP'],
  ])('throws for %s', (_label, id, code) => {
    expect(codeOf(() => resolveInstance(withCard(), id))).toBe(code);
  });

  it('works for an instance of a component with an empty tree and no props', () => {
    const doc = applyOps(sampleDocument(), [
      plain('e', 'E'),
      { t: 'insert', parent: 'root', index: 0, nodes: [instance('ei', 'e', { props: {} })] },
    ]).doc;
    expect(resolveInstance(doc, 'ei')).toEqual({
      root: 'e_root',
      nodes: { e_root: node('e_root') },
    });
  });

  it('keeps nested local instances as instances', () => {
    const doc = applyOps(withCard(), [
      plain('outer', 'Outer'),
      { t: 'insert', parent: 'outer_root', index: 0, nodes: [instance('nested', 'card')] },
      { t: 'insert', parent: 'root', index: 0, nodes: [instance('oi', 'outer')] },
    ]).doc;
    expect(resolveInstance(doc, 'oi').nodes['nested']?.kind).toBe('instance');
  });

  it('ignores overrides the component does not expose (damaged document)', () => {
    const doc = withCard();
    // card_btn has props.label, but only through the exposed name `label`;
    // `ghost` and a key spelled like a field are not exposed at all.
    doc.nodes['inst'] = {
      ...(doc.nodes['inst'] as CanvasNode),
      props: { ghost: 'G', 'props.label': 'HACK', text: 'HACK', background: '#f00' },
    };
    const resolved = resolveInstance(doc, 'inst');
    for (const id of ['card_root', 'card_title', 'card_body', 'card_btn']) {
      expect(resolved.nodes[id], id).toBe(doc.nodes[id]);
    }
  });

  it('never changes its input, and only overridden nodes are new objects', () => {
    const doc = applyOp(withCard(), {
      t: 'setProps',
      id: 'inst',
      patch: { title: 'X', bg: '#000' },
    }).doc;
    const before = structuredClone(doc);
    const first = resolveInstance(doc, 'inst');
    const second = resolveInstance(doc, 'inst');
    expect(doc).toStrictEqual(before);
    expect(second).toStrictEqual(first);
    expect(first.nodes['card_title']).not.toBe(doc.nodes['card_title']);
    expect(first.nodes['card_root']).not.toBe(doc.nodes['card_root']);
    expect(doc.nodes['card_title']?.text).toBe('Title');
    expect(doc.nodes['card_root']?.style.background).toBe('#fff');
    expect(first.nodes['card_body']).toBe(doc.nodes['card_body']);
    expect(first.nodes['card_btn']).toBe(doc.nodes['card_btn']);
  });
});

// ---------------------------------------------------------------------------
// Ops never build a document that validateDocument rejects (review fixes).

/** withCard plus a second instance `inst2`, with overrides on both. */
function withOverrides(): CanvasDocument {
  return applyOps(withCard(), [
    { t: 'insert', parent: 'root', index: 0, nodes: [instance('inst2', 'card')] },
    { t: 'setProps', id: 'inst', patch: { title: 'X', bg: '#000' } },
    { t: 'setProps', id: 'inst2', patch: { title: 'Y' } },
  ]).doc;
}

describe('overrides only use exposed props', () => {
  it('setProps of a key the component does not expose is UNKNOWN_INSTANCE_PROP', () => {
    const doc = deepFreeze(withCard());
    expect(codeOf(() => applyOp(doc, { t: 'setProps', id: 'inst', patch: { ghost: 1 } }))).toBe(
      'UNKNOWN_INSTANCE_PROP',
    );
    expect(
      codeOf(() => applyOp(doc, { t: 'setProps', id: 'inst', patch: { title: 'ok', ghost: 1 } })),
    ).toBe('UNKNOWN_INSTANCE_PROP');
  });

  it('deleting any key stays allowed, and a pack instance takes any prop', () => {
    const doc = deepFreeze(withCard());
    expect(applyOp(doc, { t: 'setProps', id: 'inst', patch: { ghost: null } }).doc).toBe(doc);
    const pack = applyOp(doc, { t: 'setProps', id: 'cta', patch: { anything: 1 } }).doc;
    expect(pack.nodes['cta']?.props['anything']).toBe(1);
  });

  it('insert of a local instance with an unknown override is UNKNOWN_INSTANCE_PROP', () => {
    const doc = deepFreeze(withCard());
    const op: Op = {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [instance('bad', 'card', { props: { title: 'ok', ghost: 1 } })],
    };
    expect(codeOf(() => applyOp(doc, op))).toBe('UNKNOWN_INSTANCE_PROP');
  });

  it('setComponent dropping a prop removes it from every instance; the inverse puts it back', () => {
    const start = deepFreeze(withOverrides());
    const { doc, inverse } = applyOp(start, {
      t: 'setComponent',
      id: 'card',
      patch: { props: CARD.props.filter((prop) => prop.name !== 'title') },
    });
    expect(doc.nodes['inst']?.props).toEqual({ bg: '#000' });
    expect(doc.nodes['inst2']?.props).toEqual({});
    expect(validateDocument(doc)).toEqual([]);
    expect(parseDocument(JSON.parse(JSON.stringify(doc))).ok).toBe(true);
    expect(inverse).toEqual({
      t: 'setComponent',
      id: 'card',
      patch: { props: CARD.props },
      instanceProps: { inst2: { title: 'Y' }, inst: { title: 'X' } },
    });
    const undone = applyOp(doc, inverse);
    expect(undone.doc).toStrictEqual(start);
    // Redo through the inverse's inverse gives the same result again.
    expect(applyOp(undone.doc, undone.inverse).doc).toStrictEqual(doc);
  });

  it('instanceProps can carry an override over to a renamed prop in the same op', () => {
    const start = deepFreeze(withOverrides());
    const renamed = CARD.props.map((prop) =>
      prop.name === 'title' ? { ...prop, name: 'heading' } : prop,
    );
    const { doc, inverse } = applyOp(start, {
      t: 'setComponent',
      id: 'card',
      patch: { props: renamed },
      instanceProps: { inst: { heading: 'X' }, inst2: { heading: 'Y' } },
    });
    expect(doc.nodes['inst']?.props).toEqual({ bg: '#000', heading: 'X' });
    expect(resolveInstance(doc, 'inst2').nodes['card_title']?.text).toBe('Y');
    expect(validateDocument(doc)).toEqual([]);
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it.each<[string, Record<string, Record<string, unknown>>, string]>([
    ['a node that is not an instance of the component', { cta: { title: 'x' } }, 'INVALID_OP'],
    ['a missing node', { ghost: { title: 'x' } }, 'INVALID_OP'],
    ['a key the component does not expose', { inst: { ghost: 1 } }, 'UNKNOWN_INSTANCE_PROP'],
  ])('instanceProps on %s is rejected', (_label, instanceProps, code) => {
    const doc = deepFreeze(withOverrides());
    const op: Op = { t: 'setComponent', id: 'card', patch: {}, instanceProps };
    expect(codeOf(() => applyOp(doc, op))).toBe(code);
  });

  it('an empty instanceProps patch on a component without instances changes nothing', () => {
    const doc = applyOp(sampleDocument(), addCard).doc;
    expect(applyOp(doc, { t: 'setComponent', id: 'card', patch: {}, instanceProps: {} }).doc).toBe(
      doc,
    );
  });
});

describe('exposing a value of a nested local instance', () => {
  /** Component outer holding `nested`, an instance of card. */
  const withNested = () =>
    applyOps(withCard(), [
      plain('outer', 'Outer'),
      { t: 'insert', parent: 'outer_root', index: 0, nodes: [instance('nested', 'card')] },
    ]).doc;

  it('rejects props.* on it (it would write an override card does not expose)', () => {
    const op: Op = {
      t: 'setComponent',
      id: 'outer',
      patch: { props: [{ name: 'a', target: { node: 'nested', field: 'props.title' } }] },
    };
    expect(codeOf(() => applyOp(deepFreeze(withNested()), op))).toBe('INVALID_OP');
  });

  it('accepts style.* on it (the instance placement)', () => {
    const props = [{ name: 'w', target: { node: 'nested', field: 'style.width' as const } }];
    const { doc } = applyOp(withNested(), { t: 'setComponent', id: 'outer', patch: { props } });
    expect(doc.components['outer']?.props).toEqual(props);
    expect(validateDocument(doc)).toEqual([]);
  });
});

describe('component names', () => {
  it.each<[string, Op, string]>([
    ['a name with a space in addComponent', plain('x', 'my comp'), 'INVALID_OP'],
    ['a lowercase name in addComponent', plain('x', 'card'), 'INVALID_OP'],
    ["another component's name in addComponent", plain('x', 'Card'), 'DUPLICATE_NAME'],
    [
      "another component's name in other case in addComponent",
      plain('x', 'CARD'),
      'DUPLICATE_NAME',
    ],
    [
      "another component's name in other case in setComponent",
      { t: 'setComponent', id: 'card', patch: { name: 'OTHER' } },
      'DUPLICATE_NAME',
    ],
    [
      'a bad name in setComponent',
      { t: 'setComponent', id: 'card', patch: { name: '3D' } },
      'INVALID_OP',
    ],
    [
      "another component's name in setComponent",
      { t: 'setComponent', id: 'card', patch: { name: 'Other' } },
      'DUPLICATE_NAME',
    ],
  ])('rejects %s', (_label, op, code) => {
    const doc = deepFreeze(applyOp(withCard(), plain('other', 'Other')).doc);
    expect(codeOf(() => applyOp(doc, op))).toBe(code);
  });

  it('setComponent may keep its own name', () => {
    const doc = withCard();
    expect(applyOp(doc, { t: 'setComponent', id: 'card', patch: { name: 'Card' } }).doc).toBe(doc);
  });

  it('setComponent may change only the case of its own name', () => {
    const { doc } = applyOp(withCard(), { t: 'setComponent', id: 'card', patch: { name: 'CArd' } });
    expect(doc.components['card']?.name).toBe('CArd');
  });

  it('validateDocument reports names that differ only in case', () => {
    const doc = applyOp(withCard(), plain('other', 'Other')).doc;
    doc.components['other'] = { ...(doc.components['other'] as ComponentDef), name: 'CARD' };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['DUPLICATE_COMPONENT_NAME', ['components', 'other', 'name']],
    ]);
  });

  it('validateDocument reports a bad and a repeated name', () => {
    const doc = applyOp(withCard(), plain('other', 'Other')).doc;
    doc.components['card'] = { ...CARD, name: 'my card' };
    doc.components['other'] = { ...(doc.components['other'] as ComponentDef), name: 'my card' };
    expect(validateDocument(doc).map((issue) => [issue.code, issue.path])).toEqual([
      ['INVALID_COMPONENT_NAME', ['components', 'card', 'name']],
      ['INVALID_COMPONENT_NAME', ['components', 'other', 'name']],
      ['DUPLICATE_COMPONENT_NAME', ['components', 'other', 'name']],
    ]);
  });
});

describe('the cycle check only walks paths the new nodes open', () => {
  /** withCard plus component `bad` whose tree holds its own instance (damaged by hand). */
  function withUnrelatedCycle(): CanvasDocument {
    const doc = applyOps(withCard(), [plain('bad', 'Bad'), plain('other', 'Other')]).doc;
    doc.nodes['bad_root'] = { ...(doc.nodes['bad_root'] as CanvasNode), children: ['bad_self'] };
    doc.nodes['bad_self'] = instance('bad_self', 'bad');
    return doc;
  }

  it('a page insert succeeds although another component has a cycle', () => {
    const doc = deepFreeze(withUnrelatedCycle());
    const { doc: next } = applyOp(doc, {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [instance('page_inst', 'card')],
    });
    expect(next.nodes['root']?.children[0]).toBe('page_inst');
  });

  it('an insert into a component tree succeeds when its own path is clean', () => {
    const doc = deepFreeze(withUnrelatedCycle());
    const { doc: next } = applyOp(doc, {
      t: 'insert',
      parent: 'card_root',
      index: 0,
      nodes: [instance('in_card', 'other')],
    });
    expect(next.nodes['card_root']?.children[0]).toBe('in_card');
    // …and a real cycle there is still caught.
    const back: Op = {
      t: 'insert',
      parent: 'other_root',
      index: 0,
      nodes: [instance('o', 'card')],
    };
    expect(codeOf(() => applyOp(next, back))).toBe('COMPONENT_CYCLE');
  });

  it('100 page inserts of instances cost about the same as 100 plain inserts (≤ 3×)', () => {
    const COMPONENTS = 20;
    const PER_COMPONENT = 90;
    const pageChildren = Array.from({ length: 200 }, (_, i) => `p${i}`);
    const pageNodes = pageChildren.map((id) => node(id));
    // 20 components of 90 nodes, each holding an instance of the next one.
    const ops: Op[] = Array.from({ length: COMPONENTS }, (_, c) => ({
      t: 'addComponent',
      component: { id: `k${c}`, name: `K${c}`, root: `k${c}_root`, props: [] },
      nodes: [
        node(`k${c}_root`, {
          children: Array.from({ length: PER_COMPONENT - 1 }, (_, i) => `k${c}_${i}`),
        }),
        ...Array.from({ length: PER_COMPONENT - 1 }, (_, i) =>
          i === 0 && c < COMPONENTS - 1
            ? instance(`k${c}_${i}`, `k${c + 1}`)
            : node(`k${c}_${i}`, { kind: 'text', text: 't', layout: { mode: 'none' } }),
        ),
      ],
    }));
    const base: CanvasDocument = {
      ...sampleDocument(),
      nodes: {
        ...sampleDocument().nodes,
        root: node('root', { children: pageChildren }),
        ...Object.fromEntries(pageNodes.map((n) => [n.id, n])),
      },
    };
    // Components in reverse so each instance's component already exists.
    const withComponents = applyOps(base, [...ops].reverse()).doc;
    expect(Object.keys(withComponents.nodes).length).toBeGreaterThan(2000);
    // Same node count, no components: the extra nodes sit in the page.
    const plainDoc: CanvasDocument = {
      ...base,
      nodes: {
        ...withComponents.nodes,
        ...Object.fromEntries(
          Object.keys(withComponents.nodes)
            .filter((id) => id.startsWith('k'))
            .map((id) => [id, node(id)]),
        ),
        root: node('root', {
          children: [...pageChildren, ...ops.map((_, c) => `k${c}_root`)],
        }),
      },
      components: {},
    };
    const time = (doc: CanvasDocument, make: (i: number) => CanvasNode): number => {
      let best = Infinity;
      for (let round = 0; round < 5; round++) {
        let current = doc;
        const startedAt = performance.now();
        for (let i = 0; i < 100; i++) {
          current = applyOp(current, {
            t: 'insert',
            parent: 'root',
            index: 0,
            nodes: [make(i)],
          }).doc;
        }
        best = Math.min(best, performance.now() - startedAt);
      }
      return best;
    };
    const plainMs = time(plainDoc, (i) => node(`new${i}`));
    const instanceMs = time(withComponents, (i) => instance(`new${i}`, 'k0'));
    expect(instanceMs).toBeLessThanOrEqual(plainMs * 3);
  });

  it('an instance insert at a page root reads no node of any component tree', () => {
    const doc = applyOps(withCard(), [
      plain('other', 'Other'),
      { t: 'insert', parent: 'other_root', index: 0, nodes: [instance('in_other', 'card')] },
    ]).doc;
    // Count every property read on the nodes of both component trees.
    let reads = 0;
    const componentNodes = [
      'card_root',
      'card_title',
      'card_body',
      'card_btn',
      'other_root',
      'in_other',
    ];
    for (const id of componentNodes) {
      doc.nodes[id] = new Proxy(doc.nodes[id] as CanvasNode, {
        get: (target, key, receiver) => {
          reads++;
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
    }
    const { doc: next } = applyOp(doc, {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [instance('page_inst', 'card', { props: { title: 'Hi' } })],
    });
    expect(next.nodes['root']?.children[0]).toBe('page_inst');
    expect(reads).toBe(0);
    // A component-tree insert does walk them (the check is still there).
    applyOp(doc, { t: 'insert', parent: 'other_root', index: 0, nodes: [instance('x', 'card')] });
    expect(reads).toBeGreaterThan(0);
  });
});

describe('PROP_TARGET_IN_USE', () => {
  it('names the prop when a target or one of its ancestors is removed', () => {
    const doc = deepFreeze(
      applyOps(withCard(), [
        { t: 'insert', parent: 'card_root', index: 3, nodes: [node('wrap')] },
        { t: 'move', id: 'card_btn', parent: 'wrap', index: 0 },
      ]).doc,
    );
    const error = (() => {
      try {
        applyOp(doc, { t: 'remove', id: 'wrap' });
      } catch (e) {
        return e as OpError;
      }
      return undefined;
    })();
    expect(error?.code).toBe('PROP_TARGET_IN_USE');
    expect(error?.message).toContain('prop label');
    expect(error?.message).toContain('card_btn');
  });
});
