import {
  createSequentialIdGenerator,
  findParent,
  planExtractComponent,
  type CanvasNode,
  type Op,
} from '@linkly/ir';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createEditorStore, type EditorState } from './editorStore';
import { buildParentIndex, updateParentIndexForOps } from './parentIndex';
import { frame, smallDocument, text } from './testDocument';

describe('buildParentIndex', () => {
  it('maps every child to its parent and leaves roots out', () => {
    const index = buildParentIndex(smallDocument());
    expect(Object.fromEntries(index)).toEqual({ a: 'root', b: 'root', label: 'root', a1: 'a' });
  });

  it('is empty for a document whose only node is a childless root', () => {
    const doc = smallDocument();
    doc.nodes = { root: frame('root') };
    expect(buildParentIndex(doc).size).toBe(0);
  });
});

describe('updateParentIndexForOps', () => {
  it('throws when ops and inverses do not pair up', () => {
    expect(() => updateParentIndexForOps(new Map(), [{ t: 'remove', id: 'a' }], [])).toThrow(
      '1 ops but 0 inverses',
    );
  });

  it('follows a component extract (addComponent, removes, insert) and its undo', () => {
    const store = createEditorStore({ doc: smallDocument() });
    const ops = planExtractComponent(store.getState().doc, {
      ids: ['a', 'b'],
      name: 'Pair',
      expose: [],
      newId: createSequentialIdGenerator(),
    });
    expect(store.getState().dispatch(ops)).toEqual({ ok: true });
    const expectIndexMatchesDoc = (ids: readonly string[]) => {
      const { doc, getParent } = store.getState();
      for (const id of ids) {
        const expected = Object.hasOwn(doc.nodes, id) ? findParent(doc, id) : undefined;
        expect(getParent(id), `parent of ${id}`).toBe(expected);
      }
    };
    const afterExtract = Object.keys(store.getState().doc.nodes);
    // Ids: c_1 component; n_1 copy of a, n_2 copy of a1, n_3 copy of b, n_4 root, n_5 instance.
    expect(store.getState().getParent('n_1')).toBe('n_4');
    expect(store.getState().getParent('n_2')).toBe('n_1');
    expect(store.getState().getParent('n_4')).toBeUndefined();
    expect(store.getState().getParent('n_5')).toBe('root');
    expectIndexMatchesDoc([...afterExtract, 'a', 'a1', 'b']);
    store.getState().undo();
    expectIndexMatchesDoc([...afterExtract, 'a', 'a1', 'b']);
    expect(store.getState().getParent('n_1')).toBeUndefined();
    expect(store.getState().getParent('a1')).toBe('a');
  });
});

// ---------------------------------------------------------------------------
// Property: after any mix of ops, undo, redo and transactions, the store's
// index matches findParent over the whole document, and holds no stale ids.

type Step =
  | { kind: 'insert'; parent: number; index: number; size: number }
  | { kind: 'remove'; target: number }
  | { kind: 'move'; target: number; parent: number; index: number }
  | { kind: 'addPage'; size: number }
  | { kind: 'removePage'; target: number }
  | { kind: 'setText'; target: number }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'begin' }
  | { kind: 'commit' }
  | { kind: 'cancel' };

const pick = fc.nat({ max: 1000 });
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('insert' as const),
      parent: pick,
      index: pick,
      size: fc.integer({ min: 1, max: 4 }),
    }),
  },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('remove' as const), target: pick }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('move' as const),
      target: pick,
      parent: pick,
      index: pick,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('addPage' as const),
      size: fc.integer({ min: 1, max: 3 }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('removePage' as const), target: pick }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('setText' as const), target: pick }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'undo' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'redo' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'begin' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'commit' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'cancel' as const }) },
);

/** A chain of `size` frames under a fresh root id: n0 → n1 → … */
const chain = (nextId: () => string, size: number): CanvasNode[] => {
  const ids = Array.from({ length: size }, nextId);
  return ids.map((id, i) => frame(id, { children: i + 1 < size ? [ids[i + 1] as string] : [] }));
};

function runStep(state: EditorState, step: Step, nextId: () => string): void {
  const nodeIds = Object.keys(state.doc.nodes);
  const pageIds = Object.keys(state.doc.pages);
  const at = <T>(list: T[], n: number): T => list[n % list.length] as T;
  const needsNode = ['insert', 'remove', 'move', 'setText'].includes(step.kind);
  // Removing the last page empties the doc; only addPage, history and transactions apply then.
  if (needsNode && nodeIds.length === 0) return;
  let op: Op;
  switch (step.kind) {
    case 'insert': {
      const parent = state.doc.nodes[at(nodeIds, step.parent)] as CanvasNode;
      op = {
        t: 'insert',
        parent: parent.id,
        index: step.index % (parent.children.length + 2),
        nodes: chain(nextId, step.size),
      };
      break;
    }
    case 'remove':
      op = { t: 'remove', id: at(nodeIds, step.target) };
      break;
    case 'move': {
      const parent = state.doc.nodes[at(nodeIds, step.parent)] as CanvasNode;
      const index = step.index % (parent.children.length + 2);
      op = { t: 'move', id: at(nodeIds, step.target), parent: parent.id, index };
      break;
    }
    case 'addPage': {
      const nodes = chain(nextId, step.size);
      const id = nextId();
      const page = { id, name: id, route: `/${id}`, root: (nodes[0] as CanvasNode).id };
      op = { t: 'addPage', page, nodes };
      break;
    }
    case 'removePage':
      op = { t: 'removePage', id: at(pageIds, step.target) };
      break;
    case 'setText':
      op = { t: 'setText', id: at(nodeIds, step.target), text: 'x' };
      break;
    case 'undo':
      state.undo();
      return;
    case 'redo':
      state.redo();
      return;
    case 'begin':
      state.beginTransaction('t');
      return;
    case 'commit':
      state.commitTransaction();
      return;
    case 'cancel':
      state.cancelTransaction();
      return;
  }
  // Failing ops (cycles, roots, out-of-range indexes, last page) are part of the test.
  state.dispatch(op);
}

describe('parent index property', () => {
  it('equals findParent for every id ever seen after hundreds of random steps', () => {
    // What actually changed the doc across all runs, so a generator whose ops
    // all fail cannot pass this test by checking an untouched document.
    const applied = new Map<string, number>();
    let checkedIds = 0;
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 200, maxLength: 400 }), (steps) => {
        const doc = smallDocument();
        doc.nodes.root = { ...doc.nodes.root!, children: ['a', 'b', 'label', 't'] };
        doc.nodes.t = text('t', 'T');
        const store = createEditorStore({ doc });
        store.getState().subscribeOps(({ source, ops }) => {
          for (const op of ops) {
            const key = source === 'dispatch' ? op.t : source;
            applied.set(key, (applied.get(key) ?? 0) + 1);
          }
        });
        let counter = 0;
        const seen = new Set(Object.keys(doc.nodes));
        const nextId = () => {
          const id = `x${counter++}`;
          seen.add(id);
          return id;
        };
        for (const step of steps) runStep(store.getState(), step, nextId);

        const final = store.getState();
        for (const id of seen) {
          const expected = Object.hasOwn(final.doc.nodes, id)
            ? findParent(final.doc, id)
            : undefined;
          expect(final.getParent(id), `parent of ${id}`).toBe(expected);
          checkedIds++;
        }
      }),
      { numRuns: 60 },
    );
    for (const kind of ['insert', 'remove', 'move', 'addPage', 'removePage', 'undo', 'redo']) {
      expect(applied.get(kind) ?? 0, kind).toBeGreaterThan(0);
    }
    expect(applied.get('cancel') ?? 0).toBeGreaterThan(0);
    expect(checkedIds).toBeGreaterThan(60 * 5);
  });
});
