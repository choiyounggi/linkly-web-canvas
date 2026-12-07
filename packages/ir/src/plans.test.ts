import { describe, expect, it } from 'vitest';
import { findInstances, resolveInstance } from './components';
import { OpError } from './errors';
import { createSequentialIdGenerator, type IdGenerator } from './id';
import { applyOp, applyOps } from './ops';
import { planDetachInstance, planExtractComponent, type ExtractComponentOptions } from './plans';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, CanvasNode, NodeId, Op } from './types';
import { validateDocument } from './validate';

let plans = 0;
/** A sequential generator whose ids carry a per-call tag, so plans in one test never collide. */
const freshIds = (): IdGenerator => {
  const tag = `t${plans++}`;
  const next = createSequentialIdGenerator();
  return (prefix) => `${tag}${next(prefix)}`;
};

const extract = (
  doc: CanvasDocument,
  opts: Partial<ExtractComponentOptions> & { ids: NodeId[] },
): Op[] => planExtractComponent(doc, { name: 'Section', expose: [], newId: freshIds(), ...opts });

const detach = (doc: CanvasDocument, id: NodeId): Op[] =>
  planDetachInstance(doc, { id, newId: freshIds() });

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error.code;
    throw error;
  }
  return undefined;
};

/** The single local instance id in `doc` under `parent`. */
const instanceIn = (doc: CanvasDocument, parent: NodeId): CanvasNode => {
  const found = (doc.nodes[parent]?.children ?? [])
    .map((id) => doc.nodes[id] as CanvasNode)
    .filter((child) => child.kind === 'instance' && child.component?.source === 'local');
  expect(found).toHaveLength(1);
  return found[0] as CanvasNode;
};

/** sampleDocument with two positioned children in the free frame. */
function withFreeChildren(): CanvasDocument {
  return applyOps(sampleDocument(), [
    {
      t: 'insert',
      parent: 'free',
      index: 0,
      nodes: [node('a', { style: { x: 5, y: 6, width: 100, height: 40, background: '#eee' } })],
    },
    {
      t: 'insert',
      parent: 'free',
      index: 1,
      nodes: [
        node('b', { kind: 'text', text: 'B', layout: { mode: 'none' }, style: { x: 50, y: 80 } }),
      ],
    },
  ]).doc;
}

describe('planExtractComponent', () => {
  it('extracts three siblings into a component with one instance; undo gives the original back', () => {
    const start = deepFreeze(sampleDocument());
    const ops = extract(start, {
      // Out of document order on purpose: the plan sorts by the parent's children.
      ids: ['caption', 'hero', 'free'],
      expose: [
        { node: 'title', field: 'text', name: 'heading' },
        { node: 'caption', field: 'text', name: 'caption' },
      ],
    });
    expect(ops.map((op) => op.t)).toEqual(['addComponent', 'remove', 'remove', 'remove', 'insert']);
    expect(ops.slice(1, 4)).toEqual([
      { t: 'remove', id: 'hero' },
      { t: 'remove', id: 'free' },
      { t: 'remove', id: 'caption' },
    ]);

    const { doc, inverses } = applyOps(start, ops);
    expect(validateDocument(doc)).toEqual([]);
    const components = Object.values(doc.components);
    expect(components).toHaveLength(1);
    const component = components[0]!;
    expect(component.name).toBe('Section');
    expect(doc.nodes['root']?.children).toHaveLength(1);
    const inst = instanceIn(doc, 'root');
    expect(doc.nodes['root']?.children[0]).toBe(inst.id);
    expect(inst.component).toEqual({ source: 'local', id: component.id });
    expect(inst).toMatchObject({ props: {}, children: [], style: {} });
    for (const id of ['hero', 'title', 'cta', 'free', 'caption']) {
      expect(doc.nodes[id]).toBeUndefined();
    }
    expect(findInstances(doc, component.id)).toEqual([inst.id]);

    // New frame root laid out like the parent (column stack, gap 0, stretch).
    const root = doc.nodes[component.root]!;
    expect(root.layout).toEqual({
      mode: 'stack',
      direction: 'column',
      gap: 0,
      align: 'stretch',
      justify: 'start',
      wrap: false,
    });
    const copies = root.children.map((id) => doc.nodes[id]!);
    expect(copies.map((c) => c.meta?.name ?? c.kind)).toEqual(['Hero', 'frame', 'text']);
    expect(copies.map((c) => c.id)).not.toContain('hero');

    // Exposed props point at the copies, never at the original ids.
    const [heading, caption] = component.props;
    expect(heading?.name).toBe('heading');
    expect(doc.nodes[heading!.target.node]?.text).toBe('Hello');
    expect(heading!.target.node).not.toBe('title');
    expect(caption?.target).toEqual({ node: copies[2]!.id, field: 'text' });

    expect(applyOps(doc, inverses).doc).toStrictEqual(start);
  });

  it('an override changes only its target; the rest follows edits to the component', () => {
    const start = sampleDocument();
    const extracted = applyOps(
      start,
      extract(start, {
        ids: ['hero', 'caption'],
        expose: [
          { node: 'title', field: 'text', name: 'heading' },
          { node: 'caption', field: 'text', name: 'caption' },
        ],
      }),
    ).doc;
    const inst = instanceIn(extracted, 'root').id;
    const [heading, caption] = Object.values(extracted.components)[0]!.props;
    let doc = applyOp(extracted, { t: 'setProps', id: inst, patch: { heading: 'X' } }).doc;
    let resolved = resolveInstance(doc, inst);
    expect(resolved.nodes[heading!.target.node]?.text).toBe('X');
    expect(resolved.nodes[caption!.target.node]?.text).toBe('Caption');

    doc = applyOps(doc, [
      { t: 'setText', id: caption!.target.node, text: 'Edited caption' },
      { t: 'setText', id: heading!.target.node, text: 'Edited heading' },
    ]).doc;
    resolved = resolveInstance(doc, inst);
    expect(resolved.nodes[caption!.target.node]?.text).toBe('Edited caption');
    expect(resolved.nodes[heading!.target.node]?.text).toBe('X');
    expect(validateDocument(doc)).toEqual([]);
  });

  it('copies keep tokens, events and responsive styles but drop source', () => {
    const start = applyOp(sampleDocument(), {
      t: 'setStyle',
      id: 'caption',
      patch: { color: { token: 'color.primary' } },
    }).doc;
    start.nodes['caption'] = {
      ...start.nodes['caption']!,
      source: { file: 'a.tsx', start: 0, end: 4 },
    };
    const { doc } = applyOps(start, extract(start, { ids: ['hero', 'caption'] }));
    const component = Object.values(doc.components)[0]!;
    const [hero, caption] = doc.nodes[component.root]!.children.map((id) => doc.nodes[id]!);
    expect(hero?.responsive).toEqual({ tablet: { width: '50%' } });
    expect(doc.nodes[hero!.children[0]!]?.events).toEqual({ onClick: 'onTitleClick' });
    expect(caption?.style.color).toEqual({ token: 'color.primary' });
    expect(caption).not.toHaveProperty('source');
  });

  it('does not change the document it plans for', () => {
    const start = deepFreeze(sampleDocument());
    extract(start, { ids: ['hero'] });
    expect(start).toStrictEqual(sampleDocument());
  });

  describe('boundaries', () => {
    it('one node: its copy is the root and keeps width and height; the instance has no style', () => {
      const start = deepFreeze(
        applyOp(sampleDocument(), { t: 'setStyle', id: 'hero', patch: { height: 300 } }).doc,
      );
      const { doc, inverses } = applyOps(start, extract(start, { ids: ['hero'] }));
      const component = Object.values(doc.components)[0]!;
      const root = doc.nodes[component.root]!;
      expect(root.meta?.name).toBe('Hero');
      expect(root.style).toMatchObject({ width: 'fill', height: 300 });
      expect(root.children).toHaveLength(2);
      const inst = instanceIn(doc, 'root');
      expect(doc.nodes['root']?.children.indexOf(inst.id)).toBe(0);
      expect(inst.style).toEqual({});
      expect(validateDocument(doc)).toEqual([]);
      expect(applyOps(doc, inverses).doc).toStrictEqual(start);
    });

    it('one node in a free parent: x and y go to the instance, width and height stay', () => {
      const start = deepFreeze(withFreeChildren());
      const { doc, inverses } = applyOps(start, extract(start, { ids: ['a'] }));
      const component = Object.values(doc.components)[0]!;
      expect(doc.nodes[component.root]?.style).toEqual({
        width: 100,
        height: 40,
        background: '#eee',
      });
      expect(instanceIn(doc, 'free').style).toEqual({ x: 5, y: 6 });
      expect(applyOps(doc, inverses).doc).toStrictEqual(start);
    });

    it('two nodes in a free parent: a column stack root, copies without x and y', () => {
      const start = deepFreeze(withFreeChildren());
      const { doc, inverses } = applyOps(start, extract(start, { ids: ['b', 'a'] }));
      const component = Object.values(doc.components)[0]!;
      const root = doc.nodes[component.root]!;
      expect(root.layout).toEqual({
        mode: 'stack',
        direction: 'column',
        gap: 0,
        align: 'start',
        justify: 'start',
        wrap: false,
      });
      const [a, b] = root.children.map((id) => doc.nodes[id]!);
      expect(a?.style).toEqual({ width: 100, height: 40, background: '#eee' });
      expect(b?.style).toEqual({});
      expect(b?.text).toBe('B');
      const inst = instanceIn(doc, 'free');
      expect(inst.style).toEqual({ x: 5, y: 6 });
      expect(doc.nodes['free']?.children).toEqual([inst.id]);
      expect(applyOps(doc, inverses).doc).toStrictEqual(start);
    });

    it('a row stack parent passes direction, gap and align to the root', () => {
      const start = applyOp(sampleDocument(), {
        t: 'setLayout',
        id: 'hero',
        layout: {
          mode: 'stack',
          direction: 'row',
          gap: { token: 'space.4' },
          align: 'center',
          justify: 'end',
          wrap: true,
        },
      }).doc;
      const { doc } = applyOps(start, extract(start, { ids: ['cta', 'title'] }));
      const component = Object.values(doc.components)[0]!;
      expect(doc.nodes[component.root]?.layout).toEqual({
        mode: 'stack',
        direction: 'row',
        gap: { token: 'space.4' },
        align: 'center',
        justify: 'start',
        wrap: false,
      });
    });

    it('with no exposed values the component has props []', () => {
      const { doc } = applyOps(sampleDocument(), extract(sampleDocument(), { ids: ['caption'] }));
      expect(Object.values(doc.components)[0]?.props).toEqual([]);
    });

    it('a selection holding a local instance keeps it as an instance', () => {
      const first = applyOps(sampleDocument(), extract(sampleDocument(), { ids: ['caption'] })).doc;
      const inst = instanceIn(first, 'root');
      const ops = extract(first, { ids: [inst.id, 'free'], name: 'Outer' });
      const { doc, inverses } = applyOps(first, ops);
      expect(validateDocument(doc)).toEqual([]);
      expect(Object.keys(doc.components)).toHaveLength(2);
      expect(applyOps(doc, inverses).doc).toStrictEqual(first);
    });
  });

  describe('errors', () => {
    it.each<[string, Partial<ExtractComponentOptions> & { ids: NodeId[] }, string]>([
      ['nodes with different parents', { ids: ['title', 'caption'] }, 'NOT_SIBLINGS'],
      ['no ids', { ids: [] }, 'INVALID_OP'],
      ['a repeated id', { ids: ['hero', 'hero'] }, 'INVALID_OP'],
      ['a missing node', { ids: ['ghost'] }, 'NODE_NOT_FOUND'],
      ['the page root', { ids: ['root'] }, 'INVALID_OP'],
      ['a name that is not PascalCase', { ids: ['hero'], name: 'section' }, 'INVALID_OP'],
      ['an empty name', { ids: ['hero'], name: '' }, 'INVALID_OP'],
      [
        'an exposed node outside the selection',
        { ids: ['hero'], expose: [{ node: 'caption', field: 'text', name: 'c' }] },
        'INVALID_OP',
      ],
      [
        'text exposed on a frame',
        { ids: ['hero'], expose: [{ node: 'hero', field: 'text', name: 'c' }] },
        'INVALID_OP',
      ],
      [
        'two exposed values with one name',
        {
          ids: ['hero'],
          expose: [
            { node: 'title', field: 'text', name: 'c' },
            { node: 'hero', field: 'style.background', name: 'c' },
          ],
        },
        'INVALID_OP',
      ],
    ])('rejects %s', (_label, opts, code) => {
      expect(codeOf(() => extract(deepFreeze(sampleDocument()), opts))).toBe(code);
    });

    it('rejects a locked node, and a node inside a locked one, with LOCKED', () => {
      const selfLocked = applyOp(sampleDocument(), {
        t: 'setMeta',
        id: 'caption',
        patch: { locked: true },
      }).doc;
      expect(codeOf(() => extract(selfLocked, { ids: ['hero', 'caption'] }))).toBe('LOCKED');
      const parentLocked = applyOp(sampleDocument(), {
        t: 'setMeta',
        id: 'hero',
        patch: { locked: true },
      }).doc;
      expect(codeOf(() => extract(parentLocked, { ids: ['title'] }))).toBe('LOCKED');
    });

    it('rejects a name an existing component has with DUPLICATE_NAME', () => {
      const doc = applyOps(sampleDocument(), extract(sampleDocument(), { ids: ['caption'] })).doc;
      expect(codeOf(() => extract(doc, { ids: ['free'], name: 'Section' }))).toBe('DUPLICATE_NAME');
      expect(codeOf(() => extract(doc, { ids: ['free'], name: 'SECTION' }))).toBe('DUPLICATE_NAME');
      expect(codeOf(() => extract(doc, { ids: ['free'], name: 'Section2' }))).toBeUndefined();
    });

    it('rejects extracting, inside component C, nodes that hold an instance of C (COMPONENT_CYCLE)', () => {
      // Only a broken document can hold this (the ops refuse to build it), so build it by hand.
      const doc = applyOps(sampleDocument(), extract(sampleDocument(), { ids: ['caption'] })).doc;
      const component = Object.values(doc.components)[0]!;
      const cRoot = component.root;
      doc.nodes[cRoot] = {
        ...doc.nodes[cRoot]!,
        kind: 'frame',
        layout: { mode: 'free' },
        children: ['self'],
      };
      doc.nodes['self'] = node('self', {
        kind: 'instance',
        component: { source: 'local', id: component.id },
        layout: { mode: 'none' },
      });
      expect(codeOf(() => extract(doc, { ids: ['self'], name: 'Inner' }))).toBe('COMPONENT_CYCLE');
    });

    it('rejects a node that is a prop target of the component it sits in', () => {
      const doc = applyOps(
        sampleDocument(),
        extract(sampleDocument(), {
          ids: ['hero'],
          expose: [{ node: 'title', field: 'text', name: 'heading' }],
        }),
      ).doc;
      const component = Object.values(doc.components)[0]!;
      const title = component.props[0]!.target.node;
      expect(codeOf(() => extract(doc, { ids: [title], name: 'Title' }))).toBe(
        'PROP_TARGET_IN_USE',
      );
    });
  });
});

describe('planDetachInstance', () => {
  /** sampleDocument where hero became component Hero (exposing heading) and its instance got heading 'X'. */
  function extracted(): { doc: CanvasDocument; inst: NodeId; componentId: string } {
    let doc = applyOps(
      sampleDocument(),
      extract(sampleDocument(), {
        ids: ['hero'],
        name: 'Hero',
        expose: [{ node: 'title', field: 'text', name: 'heading' }],
      }),
    ).doc;
    const inst = instanceIn(doc, 'root').id;
    doc = applyOp(doc, { t: 'setProps', id: inst, patch: { heading: 'X' } }).doc;
    return { doc, inst, componentId: Object.keys(doc.components)[0]! };
  }

  it('replaces the instance with plain nodes carrying the overrides; undo brings it back', () => {
    const { doc: start, inst, componentId } = extracted();
    deepFreeze(start);
    const ops = detach(start, inst);
    expect(ops.map((op) => op.t)).toEqual(['remove', 'insert']);
    const { doc, inverses } = applyOps(start, ops);
    expect(validateDocument(doc)).toEqual([]);
    expect(doc.nodes[inst]).toBeUndefined();
    const copy = doc.nodes[doc.nodes['root']!.children[0]!]!;
    expect(copy.kind).toBe('frame');
    expect(copy.meta?.name).toBe('Hero');
    const [title, cta] = copy.children.map((id) => doc.nodes[id]!);
    expect(title?.text).toBe('X');
    expect(cta?.component).toEqual({ source: 'pack', pack: 'ui-kit', name: 'Button' });
    // The component stays, now without instances.
    expect(findInstances(doc, componentId)).toEqual([]);
    expect(Object.keys(doc.nodes)).toEqual(
      expect.arrayContaining(Object.keys(start.nodes).filter((id) => id !== inst)),
    );
    expect(applyOps(doc, inverses).doc).toStrictEqual(start);
  });

  it("puts the instance's x, y, width and height on the copy's root", () => {
    const start = withFreeChildren();
    let doc = applyOps(start, extract(start, { ids: ['a'] })).doc;
    const inst = instanceIn(doc, 'free').id;
    doc = applyOp(doc, { t: 'setStyle', id: inst, patch: { width: 300, opacity: 0.5 } }).doc;
    const { doc: detached } = applyOps(doc, detach(doc, inst));
    const copy = detached.nodes[detached.nodes['free']!.children[0]!]!;
    expect(copy.style).toEqual({ x: 5, y: 6, width: 300, height: 40, background: '#eee' });
  });

  it("merges the instance's meta, responsive and state styles over the root's", () => {
    const { doc: base, inst } = extracted();
    const start = deepFreeze(
      applyOps(base, [
        { t: 'setMeta', id: inst, patch: { hidden: true, name: 'My hero' } },
        { t: 'setStyle', id: inst, bp: 'tablet', patch: { width: '100%' } },
        { t: 'setStyle', id: inst, bp: 'mobile', patch: { height: 10 } },
        { t: 'setStyle', id: inst, state: 'hover', patch: { opacity: 0.5 } },
      ]).doc,
    );
    const { doc, inverses } = applyOps(start, detach(start, inst));
    const copy = doc.nodes[doc.nodes['root']!.children[0]!]!;
    expect(copy.meta).toEqual({ name: 'My hero', hidden: true });
    expect(copy.responsive).toEqual({ tablet: { width: '100%' }, mobile: { height: 10 } });
    expect(copy.states).toEqual({
      hover: { background: { token: 'color.primary' }, opacity: 0.5 },
    });
    expect(validateDocument(doc)).toEqual([]);
    expect(applyOps(doc, inverses).doc).toStrictEqual(start);
  });

  it('an instance without meta or responsive styles keeps the root’s own', () => {
    const { doc: start, inst } = extracted();
    const { doc } = applyOps(start, detach(start, inst));
    const copy = doc.nodes[doc.nodes['root']!.children[0]!]!;
    expect(copy.meta).toEqual({ name: 'Hero' });
    expect(copy.responsive).toEqual({ tablet: { width: '50%' } });
  });

  it('detaches one level: a local instance inside the component stays an instance', () => {
    const { doc: base, inst: heroInst, componentId } = extracted();
    // Turn the Hero instance itself into component Outer, so Outer holds an instance of Hero.
    let doc = applyOps(base, extract(base, { ids: [heroInst], name: 'Outer' })).doc;
    const outerInst = instanceIn(doc, 'root').id;
    const { doc: detached } = applyOps(doc, detach(doc, outerInst));
    const copy = detached.nodes[detached.nodes['root']!.children[0]!]!;
    expect(copy.kind).toBe('instance');
    expect(copy.component).toEqual({ source: 'local', id: componentId });
    expect(copy.props).toEqual({ heading: 'X' });
    expect(copy.id).not.toBe(heroInst);
    doc = detached;
    expect(validateDocument(doc)).toEqual([]);
  });

  it.each([
    ['a missing node', 'ghost', 'NODE_NOT_FOUND'],
    ['a frame', 'hero', 'INVALID_OP'],
    ['a pack instance', 'cta', 'INVALID_OP'],
  ])('rejects %s', (_label, id, code) => {
    expect(codeOf(() => detach(sampleDocument(), id))).toBe(code);
  });
});
