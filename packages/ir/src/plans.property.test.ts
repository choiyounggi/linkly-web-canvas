import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { findInstances, localComponentOf, walk } from './components';
import { findParent, rootIds } from './document';
import { OpError, type OpErrorCode } from './errors';
import { createSequentialIdGenerator, type IdGenerator } from './id';
import { applyOps } from './ops';
import { planDetachInstance, planExtractComponent } from './plans';
import { documentSchema } from './schema';
import { deepFreeze, node, STACK } from './test-helpers';
import type { CanvasDocument, CanvasNode, Layout, NodeId, Op, PropField } from './types';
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

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length] as T;

/** A parent with children and a non-empty subset of them, chosen by `at` and `mask`. */
function chooseSiblings(doc: CanvasDocument, at: number, mask: number): NodeId[] | undefined {
  const parents = Object.values(doc.nodes).filter((n) => n.children.length > 0);
  if (parents.length === 0) return undefined;
  const parent = pick(parents, at);
  const chosen = parent.children.filter((_, i) => (mask >> i) % 2 === 1);
  // Reverse so the plan has to sort them back into the parent's order.
  return (chosen.length > 0 ? chosen : [parent.children[0] as NodeId]).reverse();
}

/** Up to `count` values to expose from the trees under `ids`: text, style.* and props.*. */
function chooseExpose(doc: CanvasDocument, ids: NodeId[], count: number, seed: number) {
  const candidates: { node: NodeId; field: PropField }[] = [];
  for (const id of ids) {
    for (const n of walk(doc.nodes, id)) {
      if (n.kind === 'text') candidates.push({ node: n.id, field: 'text' });
      candidates.push({ node: n.id, field: 'style.background' });
      if (localComponentOf(n) === undefined) candidates.push({ node: n.id, field: 'props.label' });
    }
  }
  const out: { node: NodeId; field: PropField; name: string }[] = [];
  for (let i = 0; i < count && candidates.length > 0; i++) {
    const [chosen] = candidates.splice((seed + i * 7) % candidates.length, 1);
    out.push({ ...(chosen as { node: NodeId; field: PropField }), name: `p${i}` });
  }
  return out;
}

/** A value for an override, by field kind; unknown fields get a string. */
const overrideValue = (field: PropField | undefined, n: number): unknown =>
  field === 'style.background' ? `#${(n % 4096).toString(16).padStart(3, '0')}` : `v${n}`;

/** Runs `fn`; an OpError whose code is in `allowed` becomes undefined, anything else is rethrown. */
function attempt<T>(allowed: readonly OpErrorCode[], fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (error instanceof OpError && allowed.includes(error.code)) return undefined;
    throw error;
  }
}

const actionArb = fc.record({
  kind: fc.nat(7),
  a: fc.nat(),
  b: fc.nat(),
  c: fc.nat(),
  flag: fc.boolean(),
});
type Action = typeof actionArb extends fc.Arbitrary<infer T> ? T : never;

/** What happened across all runs, so a generator stuck on fallbacks cannot pass. */
type Seen = Record<string, number>;

/**
 * One random action on `doc`: the ops it applies (undefined when the action
 * did not apply, or was rejected for an expected reason). Unknown-override
 * setProps must be rejected with UNKNOWN_INSTANCE_PROP and is never applied.
 */
function act(
  doc: CanvasDocument,
  action: Action,
  newId: IdGenerator,
  seen: Seen,
): Op[] | undefined {
  const count = (key: string) => (seen[key] = (seen[key] ?? 0) + 1);
  const instances = Object.values(doc.nodes).filter((n) => localComponentOf(n) !== undefined);
  const components = Object.values(doc.components);
  const roots = rootIds(doc);
  switch (action.kind) {
    case 0:
    case 1: {
      const ids = chooseSiblings(doc, action.a, action.b);
      if (ids === undefined) return undefined;
      const expose = chooseExpose(doc, ids, action.c % 4, action.a);
      const ops = attempt(['PROP_TARGET_IN_USE'], () =>
        planExtractComponent(doc, {
          ids,
          name: `C${newId('k')}`.replace(/[^A-Za-z0-9]/g, ''),
          expose,
          newId,
        }),
      );
      if (ops === undefined) return undefined;
      count('extract');
      const parent = findParent(doc, ids[0] as NodeId) as NodeId;
      if (!walk(doc.nodes, pick(Object.values(doc.pages), 0).root).some((n) => n.id === parent)) {
        count('extract in a component');
      }
      if (ids.some((id) => walk(doc.nodes, id).some((n) => localComponentOf(n) !== undefined))) {
        count('extract holding an instance');
      }
      if (expose.some((e) => e.field.startsWith('style.'))) count('expose style');
      if (expose.some((e) => e.field.startsWith('props.'))) count('expose props');
      return ops;
    }
    case 2: {
      if (instances.length === 0) return undefined;
      const inst = pick(instances, action.a);
      const component = doc.components[localComponentOf(inst) as string];
      const exposed = component?.props ?? [];
      if (action.flag || exposed.length === 0) {
        const op: Op = { t: 'setProps', id: inst.id, patch: { notExposed: 1 } };
        expect(() => applyOps(doc, [op])).toThrow(
          expect.objectContaining({ code: 'UNKNOWN_INSTANCE_PROP' }) as OpError,
        );
        count('unknown override rejected');
        return undefined;
      }
      const prop = pick(exposed, action.b);
      const value = action.c % 4 === 0 ? null : overrideValue(prop.target.field, action.c);
      count('setProps');
      return [{ t: 'setProps', id: inst.id, patch: { [prop.name]: value } }];
    }
    case 3: {
      if (components.length === 0) return undefined;
      const component = pick(components, action.a);
      const props = component.props.filter((_, i) => (action.b >> i) % 2 === 1);
      const dropped = component.props.filter((p) => !props.includes(p)).map((p) => p.name);
      const overridden = findInstances(doc, component.id).some((id) =>
        dropped.some((name) => Object.hasOwn(doc.nodes[id]?.props ?? {}, name)),
      );
      if (overridden) count('setComponent drops an override');
      count('setComponent');
      return [
        {
          t: 'setComponent',
          id: component.id,
          patch: action.flag
            ? { props, name: `R${newId('k')}`.replace(/[^A-Za-z0-9]/g, '') }
            : { props },
        },
      ];
    }
    case 4: {
      // A component root that is an instance has no parent to put the copy in (INVALID_OP).
      const detachable = instances.filter((n) => !roots.has(n.id));
      if (detachable.length === 0) return undefined;
      const ops = attempt(['PROP_TARGET_IN_USE'], () =>
        planDetachInstance(doc, { id: pick(detachable, action.a).id, newId }),
      );
      if (ops !== undefined) count('detach');
      return ops;
    }
    case 5: {
      if (components.length === 0) return undefined;
      const component = pick(components, action.a);
      const containers = Object.values(doc.nodes).filter(
        (n) => n.kind === 'frame' && localComponentOf(n) === undefined,
      );
      const parent = pick(containers, action.b);
      const prop = component.props.length > 0 ? pick(component.props, action.c) : undefined;
      const props =
        prop === undefined ? {} : { [prop.name]: overrideValue(prop.target.field, action.c) };
      const instance = node(newId('n'), {
        kind: 'instance',
        component: { source: 'local', id: component.id },
        layout: { mode: 'none' },
        props: props as CanvasNode['props'],
      });
      const op: Op = { t: 'insert', parent: parent.id, index: 0, nodes: [instance] };
      const ok = attempt(['COMPONENT_CYCLE'], () => applyOps(doc, [op]));
      count(ok === undefined ? 'insert refused as a cycle' : 'insert instance');
      return ok === undefined ? undefined : [op];
    }
    case 6: {
      const movable = Object.keys(doc.nodes).filter((id) => !roots.has(id));
      if (movable.length === 0) return undefined;
      const id = pick(movable, action.a);
      if (action.flag) {
        const op: Op = { t: 'remove', id };
        const ok = attempt(['PROP_TARGET_IN_USE'], () => applyOps(doc, [op]));
        if (ok !== undefined) count('remove');
        return ok === undefined ? undefined : [op];
      }
      const banned = new Set(walk(doc.nodes, id).map((n) => n.id));
      const targets = Object.values(doc.nodes).filter(
        (n) => n.kind === 'frame' && !banned.has(n.id) && localComponentOf(n) === undefined,
      );
      if (targets.length === 0) return undefined;
      const op: Op = { t: 'move', id, parent: pick(targets, action.b).id, index: 0 };
      const ok = attempt(['COMPONENT_CYCLE', 'PROP_TARGET_IN_USE'], () => applyOps(doc, [op]));
      if (ok !== undefined) count('move');
      return ok === undefined ? undefined : [op];
    }
    default:
      return undefined; // 7 = undo, handled by the caller
  }
}

describe('component ops properties (fast-check)', () => {
  it('any mix of extract, overrides, setComponent, detach, insert, move, remove and undo keeps the document valid and undoes to the start', () => {
    const seen: Seen = {};
    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 3, maxLength: 20 }),
        fc.array(actionArb, { minLength: 2, maxLength: 3 }),
        fc.array(actionArb, { minLength: 10, maxLength: 40 }),
        (steps, setup, actions) => {
          const newId = tagged('g');
          // Start from a document that already has components and instances.
          let start = buildDocument(steps);
          for (const action of setup) {
            const ops = act(start, { ...action, kind: 0 }, newId, {});
            if (ops !== undefined) start = applyOps(start, ops).doc;
          }
          deepFreeze(start);
          expect(validateDocument(start)).toEqual([]);

          let doc = start;
          const history: Op[][] = [];
          for (const action of actions) {
            if (action.kind === 7) {
              const last = history.pop();
              if (last === undefined) continue;
              doc = deepFreeze(applyOps(doc, last).doc);
              seen['undo'] = (seen['undo'] ?? 0) + 1;
            } else {
              const ops = act(doc, action, newId, seen);
              if (ops === undefined) continue;
              const result = applyOps(doc, ops);
              doc = deepFreeze(result.doc);
              history.push(result.inverses);
            }
            expect(validateDocument(doc)).toEqual([]);
          }
          expect(documentSchema.safeParse(JSON.parse(JSON.stringify(doc))).success).toBe(true);
          while (history.length > 0) doc = applyOps(doc, history.pop() as Op[]).doc;
          expect(doc).toStrictEqual(start);
        },
      ),
      { numRuns: 150 },
    );
    for (const key of [
      'extract',
      'extract in a component',
      'extract holding an instance',
      'expose style',
      'expose props',
      'setProps',
      'unknown override rejected',
      'setComponent',
      'setComponent drops an override',
      'detach',
      'insert instance',
      'insert refused as a cycle',
      'move',
      'remove',
      'undo',
    ]) {
      expect(seen[key] ?? 0, key).toBeGreaterThan(0);
    }
  });

  it('a random group that is not one parent’s children is always NOT_SIBLINGS', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 2, maxLength: 25 }), fc.nat(), (steps, n) => {
        const doc = buildDocument(steps);
        const ids = Object.keys(doc.nodes).filter((id) => id !== 'root');
        const a = pick(ids, n);
        const others = ids.filter((id) => findParent(doc, id) !== findParent(doc, a));
        if (others.length === 0) return;
        const b = pick(others, n);
        expect(() =>
          planExtractComponent(doc, { ids: [a, b], name: 'Comp', expose: [], newId: tagged('x') }),
        ).toThrow(expect.objectContaining({ code: 'NOT_SIBLINGS' }) as OpError);
      }),
      { numRuns: 100 },
    );
  });
});
