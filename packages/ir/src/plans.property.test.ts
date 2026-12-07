import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { findInstances, resolveInstance } from './components';
import { OpError } from './errors';
import { createSequentialIdGenerator, type IdGenerator } from './id';
import { applyOps } from './ops';
import { planDetachInstance, planExtractComponent } from './plans';
import { deepFreeze, node, STACK } from './test-helpers';
import type { CanvasDocument, CanvasNode, Layout, NodeId, PropField } from './types';
import { validateDocument } from './validate';

const LAYOUTS: Layout[] = [
  STACK,
  { ...STACK, direction: 'row', gap: 8, align: 'center' },
  { mode: 'free' },
  { mode: 'grid', columns: '1fr 1fr', rowGap: 4, columnGap: 4 },
];

/** One random node: a container (with a layout) or a text, under an earlier container. */
const stepArb = fc.record({
  parent: fc.nat(),
  text: fc.boolean(),
  layout: fc.nat(LAYOUTS.length - 1),
  x: fc.integer({ min: -50, max: 500 }),
  width: fc.option(fc.integer({ min: 1, max: 400 }), { nil: undefined }),
});

type Step = typeof stepArb extends fc.Arbitrary<infer T> ? T : never;

/** A one-page document built from `steps`; children of a free parent get x and y. */
function buildDocument(steps: Step[]): CanvasDocument {
  const nodes: Record<NodeId, CanvasNode> = { root: node('root', { layout: { mode: 'free' } }) };
  const containers: NodeId[] = ['root'];
  steps.forEach((step, i) => {
    const parent = nodes[containers[step.parent % containers.length] as NodeId] as CanvasNode;
    const id = `r${i}`;
    const style = {
      ...(parent.layout.mode === 'free' ? { x: step.x, y: step.x + 1 } : {}),
      ...(step.width === undefined ? {} : { width: step.width }),
    };
    nodes[id] = step.text
      ? node(id, { kind: 'text', text: `t${i}`, layout: { mode: 'none' }, style })
      : node(id, { layout: LAYOUTS[step.layout] as Layout, style });
    nodes[parent.id] = { ...parent, children: [...parent.children, id] };
    if (!step.text) containers.push(id);
  });
  return {
    schemaVersion: 1,
    pages: { p: { id: 'p', name: 'P', route: '/', root: 'root' } },
    nodes,
    components: {},
    tokens: {},
  };
}

const tagged = (tag: string): IdGenerator => {
  const next = createSequentialIdGenerator();
  return (prefix) => `${tag}${next(prefix)}`;
};

/** A parent with children and a non-empty subset of them, chosen by `pick` and `mask`. */
function chooseSiblings(doc: CanvasDocument, pick: number, mask: number): NodeId[] | undefined {
  const parents = Object.values(doc.nodes).filter((n) => n.children.length > 0);
  if (parents.length === 0) return undefined;
  const parent = parents[pick % parents.length] as CanvasNode;
  const chosen = parent.children.filter((_, i) => (mask >> i) % 2 === 1);
  // Reverse so the plan has to sort them back into the parent's order.
  return (chosen.length > 0 ? chosen : [parent.children[0] as NodeId]).reverse();
}

describe('planExtractComponent / planDetachInstance properties (fast-check)', () => {
  it('extract then undo, and extract → override → detach then undo, give the start back', () => {
    let extracted = 0;
    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 1, maxLength: 25 }),
        fc.nat(),
        fc.nat(),
        fc.string({ maxLength: 8 }),
        (steps, pick, mask, value) => {
          const start = deepFreeze(buildDocument(steps));
          const ids = chooseSiblings(start, pick, mask);
          if (ids === undefined) return;
          const texts = ids.filter((id) => start.nodes[id]?.kind === 'text');
          const expose = texts.map((id, i) => ({
            node: id,
            field: 'text' as PropField,
            name: `p${i}`,
          }));
          const ops = planExtractComponent(start, {
            ids,
            name: 'Comp',
            expose,
            newId: tagged('e'),
          });
          const { doc, inverses } = applyOps(start, ops);
          deepFreeze(doc);
          expect(validateDocument(doc)).toEqual([]);
          for (const id of ids) expect(doc.nodes[id]).toBeUndefined();
          const componentId = Object.keys(doc.components)[0] as string;
          const [instanceId] = findInstances(doc, componentId);
          expect(instanceId).toBeDefined();
          expect(applyOps(doc, inverses).doc).toStrictEqual(start);
          extracted++;

          // Override every exposed prop, then detach: the copy carries the overrides.
          const overrides = Object.fromEntries(expose.map((e) => [e.name, value]));
          const overridden = applyOps(doc, [
            { t: 'setProps', id: instanceId as NodeId, patch: overrides },
          ]).doc;
          const resolved = resolveInstance(overridden, instanceId as NodeId);
          for (const prop of doc.components[componentId]?.props ?? []) {
            expect(resolved.nodes[prop.target.node]?.text).toBe(value);
          }
          const detach = planDetachInstance(overridden, {
            id: instanceId as NodeId,
            newId: tagged('d'),
          });
          const detached = applyOps(overridden, detach);
          expect(validateDocument(detached.doc)).toEqual([]);
          expect(findInstances(detached.doc, componentId)).toEqual([]);
          expect(applyOps(detached.doc, detached.inverses).doc).toStrictEqual(overridden);
        },
      ),
      { numRuns: 200 },
    );
    expect(extracted).toBeGreaterThan(150);
  });

  it('a random group that is not one parent’s children is always NOT_SIBLINGS', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 2, maxLength: 25 }), fc.nat(), (steps, n) => {
        const doc = buildDocument(steps);
        const ids = Object.keys(doc.nodes).filter((id) => id !== 'root');
        const a = ids[n % ids.length] as NodeId;
        const others = ids.filter((id) => {
          const parentOf = (x: NodeId) =>
            Object.values(doc.nodes).find((p) => p.children.includes(x))?.id;
          return parentOf(id) !== parentOf(a);
        });
        if (others.length === 0) return;
        const b = others[n % others.length] as NodeId;
        expect(() =>
          planExtractComponent(doc, { ids: [a, b], name: 'Comp', expose: [], newId: tagged('x') }),
        ).toThrow(expect.objectContaining({ code: 'NOT_SIBLINGS' }) as OpError);
      }),
      { numRuns: 100 },
    );
  });
});
