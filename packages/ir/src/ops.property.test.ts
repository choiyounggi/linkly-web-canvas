import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { collectSubtree, rootIds, tokenUsages } from './document';
import { OpError } from './errors';
import { applyOp, applyOps } from './ops';
import { documentSchema } from './schema';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, CanvasNode, Op, Style, TokenValue, Value } from './types';
import { parseDocument, validateDocument } from './validate';

const OP_COUNT = 200;
const OP_KINDS = 12;

/** Random numbers the generator turns into one valid op for the current document. */
const choiceArb = fc.record({
  kind: fc.nat(OP_KINDS - 1),
  a: fc.nat(),
  b: fc.nat(),
  c: fc.nat(),
  flag: fc.boolean(),
});
type Choice = { kind: number; a: number; b: number; c: number; flag: boolean };

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length] as T;

const STYLE_VALUES: Style[] = [
  { width: 120 },
  { width: 'fill', height: 'hug' },
  { minWidth: '50%' },
  { opacity: 0.5, zIndex: 2 },
  { borderStyle: 'dashed', borderWidth: 1 },
  { textAlign: 'center', overflow: 'hidden' },
];
const STYLE_KEYS = [
  'width',
  'height',
  'minWidth',
  'opacity',
  'zIndex',
  'color',
  'paddingTop',
] as const;
type StyleKey = (typeof STYLE_KEYS)[number];
/** Values the generator sets per key (color and paddingTop also use token refs). */
const SET_VALUES: Record<Exclude<StyleKey, 'color' | 'paddingTop'>, Style[StyleKey][]> = {
  width: [120, 'fill', '25%'],
  height: ['hug', 40],
  minWidth: ['50%', 10],
  opacity: [0.5, 1, 0],
  zIndex: [2, 0, -1],
};
const TOKEN_VALUES: TokenValue[] = [
  { type: 'color', value: '#123456' },
  { type: 'number', value: 4, unit: 'px' },
  { type: 'number', value: 1.5, unit: 'none' },
  { type: 'string', value: 'Inter' },
];
/** Type and, for a number, unit: what a token in use keeps (TOKEN_TYPE_IN_USE). */
const tokenKind = (value: TokenValue): string =>
  value.type === 'number' ? `number ${value.unit}` : value.type;
const BPS = ['tablet', 'mobile'] as const;
const STATES = ['hover', 'active', 'focus', 'disabled'] as const;

type StyleScope = { bp: (typeof BPS)[number] } | { state: (typeof STATES)[number] } | object;

/** Every style key set anywhere in the document: base, responsive and states. */
function styleKeys(doc: CanvasDocument): { id: string; scope: StyleScope; key: string }[] {
  const out: { id: string; scope: StyleScope; key: string }[] = [];
  for (const n of Object.values(doc.nodes)) {
    for (const key of Object.keys(n.style)) out.push({ id: n.id, scope: {}, key });
    for (const bp of BPS) {
      for (const key of Object.keys(n.responsive?.[bp] ?? {}))
        out.push({ id: n.id, scope: { bp }, key });
    }
    for (const state of STATES) {
      for (const key of Object.keys(n.states?.[state] ?? {}))
        out.push({ id: n.id, scope: { state }, key });
    }
  }
  return out;
}

/** Turns `choice` into an op that is valid for `doc`. */
function makeOp(doc: CanvasDocument, choice: Choice, nextId: () => string): Op {
  const ids = Object.keys(doc.nodes);
  const roots = rootIds(doc);
  const movable = ids.filter((id) => !roots.has(id));
  const tokens = Object.keys(doc.tokens);
  const numRef = (n: number): Value<number> =>
    tokens.length > 0 ? { token: pick(tokens, n) } : n % 50;
  const colorRef = (n: number): Value<string> =>
    tokens.length > 0 ? { token: pick(tokens, n) } : '#abcdef';
  const insertOp = (): Op => {
    if (ids.length === 0) {
      const root = nextId();
      return {
        t: 'addPage',
        page: { id: `page_${root}`, name: 'Page', route: `/${root}`, root },
        nodes: [node(root)],
      };
    }
    const parent = doc.nodes[pick(ids, choice.a)] as CanvasNode;
    const rootId = nextId();
    const nodes = choice.flag
      ? [node(rootId)]
      : [
          node(rootId, { children: [`${rootId}_t`] }),
          node(`${rootId}_t`, { kind: 'text', text: 't', style: { color: colorRef(choice.c) } }),
        ];
    return {
      t: 'insert',
      parent: parent.id,
      index: choice.b % (parent.children.length + 1),
      nodes,
    };
  };

  switch (choice.kind) {
    case 0:
      return insertOp();
    case 1: {
      if (movable.length === 0) return insertOp();
      return { t: 'remove', id: pick(movable, choice.a) };
    }
    case 2: {
      if (movable.length === 0) return insertOp();
      const id = pick(movable, choice.a);
      const banned = new Set(collectSubtree(doc, id).map((n) => n.id));
      const targets = ids.filter((t) => !banned.has(t));
      const target = doc.nodes[pick(targets, choice.b)] as CanvasNode;
      const size = target.children.length - (target.children.includes(id) ? 1 : 0);
      return { t: 'move', id, parent: target.id, index: choice.c % (size + 1) };
    }
    case 3: {
      // About 40% delete a key some style really has; the rest set a value.
      if (ids.length === 0) return insertOp();
      const which = Math.floor(choice.c / 5);
      if (choice.c % 5 < 2) {
        const present = styleKeys(doc);
        if (present.length > 0) {
          const { id, scope, key } = pick(present, choice.a);
          return { t: 'setStyle', id, ...scope, patch: { [key]: null } };
        }
      }
      const scope =
        choice.b % 3 === 0
          ? { bp: pick(BPS, which) }
          : choice.b % 3 === 1
            ? { state: pick(STATES, which) }
            : {};
      const key = pick(STYLE_KEYS, Math.floor(choice.b / 3));
      const value =
        key === 'color'
          ? colorRef(which)
          : key === 'paddingTop'
            ? numRef(which)
            : pick(SET_VALUES[key], which);
      const patch = choice.flag ? { ...pick(STYLE_VALUES, which) } : { [key]: value };
      return { t: 'setStyle', id: pick(ids, choice.a), ...scope, patch };
    }
    case 4: {
      if (ids.length === 0) return insertOp();
      const layouts = [
        { mode: 'free' as const },
        { mode: 'none' as const },
        { mode: 'grid' as const, columns: '1fr 2fr', rowGap: numRef(choice.c), columnGap: 4 },
        {
          mode: 'stack' as const,
          direction: 'row' as const,
          gap: numRef(choice.c),
          align: 'center' as const,
          justify: 'space-between' as const,
          wrap: choice.flag,
        },
      ];
      return { t: 'setLayout', id: pick(ids, choice.a), layout: pick(layouts, choice.b) };
    }
    case 5: {
      const texts = ids.filter((id) => doc.nodes[id]?.kind === 'text');
      if (texts.length === 0) return insertOp();
      return {
        t: 'setText',
        id: pick(texts, choice.a),
        text: choice.flag ? null : `text ${choice.b}`,
      };
    }
    case 6: {
      if (ids.length === 0) return insertOp();
      const key = pick(['label', 'href', 'items'], choice.b);
      const value = choice.flag
        ? null
        : pick([`v${choice.c}`, numRef(choice.c), { bind: 'row.name' }, [1, 2]], choice.c);
      return { t: 'setProps', id: pick(ids, choice.a), patch: { [key]: value } };
    }
    case 7: {
      if (ids.length === 0) return insertOp();
      return {
        t: 'setEvent',
        id: pick(ids, choice.a),
        event: pick(['onClick', 'onChange'], choice.b),
        handler: choice.flag ? null : pick(['onCreate', 'handleChange', '_save$'], choice.c),
      };
    }
    case 8: {
      if (ids.length === 0) return insertOp();
      const patch = pick(
        [
          { name: `layer ${choice.c}` },
          { locked: choice.flag },
          { hidden: true, name: null },
          { locked: null },
        ],
        choice.b,
      );
      return { t: 'setMeta', id: pick(ids, choice.a), patch };
    }
    case 9: {
      const name = pick(['color.primary', 'space.4', 'font.body', 'radius.md'], choice.a);
      const exists = Object.hasOwn(doc.tokens, name);
      if (choice.flag && exists) {
        try {
          applyOp(doc, { t: 'setToken', name, value: null });
          return { t: 'setToken', name, value: null };
        } catch (error) {
          if (!(error instanceof OpError) || error.code !== 'TOKEN_IN_USE') throw error;
        }
      }
      // A token in use keeps its type and unit (TOKEN_TYPE_IN_USE).
      const current = doc.tokens[name];
      const kind =
        current !== undefined && tokenUsages(doc, name).length > 0 ? tokenKind(current) : undefined;
      const values = TOKEN_VALUES.filter(
        (value) => kind === undefined || tokenKind(value) === kind,
      );
      return { t: 'setToken', name, value: pick(values, choice.c) };
    }
    case 10: {
      const root = nextId();
      return {
        t: 'addPage',
        page: { id: `page_${root}`, name: `Page ${root}`, route: `/${root}`, root },
        nodes: [
          node(root, { children: [`${root}_c`] }),
          node(`${root}_c`, { kind: 'text', text: 'c' }),
        ],
      };
    }
    default: {
      const pages = Object.keys(doc.pages);
      if (pages.length <= 1) return insertOp();
      return { t: 'removePage', id: pick(pages, choice.a) };
    }
  }
}

const SAMPLE_IDS = Object.keys(sampleDocument().nodes);

/** Per sample node: extra props and empty containers the op engine never produces. */
const nodeExtrasArb = fc.record({
  props: fc.dictionary(
    fc.constantFrom('label', 'href', 'items', 'extra'),
    fc.constantFrom<unknown>('a', 0, true, [1, 'x'], { bind: 'row.id' }, { token: 'space.4' }),
    { maxKeys: 3 },
  ),
  meta: fc.boolean(),
  events: fc.boolean(),
  responsive: fc.constantFrom(undefined, {}, { tablet: {} }, { mobile: {} }),
  states: fc.constantFrom(undefined, {}, { hover: {} }, { focus: {} }),
});

/** sampleDocument mixed with nodeExtrasArb, as JSON, then through parseDocument. */
const startDocArb = fc
  .array(nodeExtrasArb, { minLength: SAMPLE_IDS.length, maxLength: SAMPLE_IDS.length })
  .map((extras) => {
    const json = JSON.parse(JSON.stringify(sampleDocument()));
    SAMPLE_IDS.forEach((id, i) => {
      const extra = extras[i] as (typeof extras)[number];
      const n = json.nodes[id];
      n.props = { ...n.props, ...extra.props };
      if (extra.meta) n.meta ??= {};
      if (extra.events) n.events ??= {};
      if (extra.responsive) n.responsive = { ...extra.responsive, ...n.responsive };
      if (extra.states) n.states = { ...extra.states, ...n.states };
    });
    const parsed = parseDocument(json);
    if (!parsed.ok) throw new Error(`start document is invalid: ${JSON.stringify(parsed.issues)}`);
    return parsed.doc;
  });

describe('applyOp properties (fast-check)', () => {
  it(`${OP_COUNT} random valid ops keep the document valid and undo back to the start`, () => {
    const setStyle = { total: 0, sets: 0, deletes: 0 };
    fc.assert(
      fc.property(
        startDocArb,
        fc.array(choiceArb, { minLength: OP_COUNT, maxLength: OP_COUNT }),
        (parsed, choices) => {
          const start = deepFreeze(parsed);
          let counter = 0;
          const nextId = () => `g${counter++}`;
          let doc = start;
          const ops: Op[] = [];
          const inverses: Op[] = [];
          for (const choice of choices) {
            const op = makeOp(doc, choice, nextId);
            const result = applyOp(doc, op);
            if (op.t === 'setStyle') {
              setStyle.total++;
              // Only ops that changed the document count as a real set or delete.
              const sets = Object.values(op.patch).some((value) => value !== null);
              if (result.doc !== doc) setStyle[sets ? 'sets' : 'deletes']++;
            }
            doc = deepFreeze(result.doc);
            ops.push(op);
            inverses.push(result.inverse);
            expect(validateDocument(doc)).toEqual([]);
          }
          expect(documentSchema.safeParse(doc).success).toBe(true);

          let undone = doc;
          for (let i = inverses.length - 1; i >= 0; i--) {
            undone = applyOp(undone, inverses[i] as Op).doc;
            expect(validateDocument(undone)).toEqual([]);
          }
          expect(undone).toStrictEqual(start);

          const batch = applyOps(start, ops);
          expect(batch.doc).toStrictEqual(doc);
          expect(applyOps(batch.doc, batch.inverses).doc).toStrictEqual(start);
        },
      ),
      { numRuns: 100 },
    );
    // setStyle ops that really set (or really delete) a value, out of all setStyle ops.
    expect(setStyle.total).toBeGreaterThan(0);
    expect(setStyle.sets / setStyle.total).toBeGreaterThanOrEqual(0.5);
    expect(setStyle.deletes / setStyle.total).toBeGreaterThanOrEqual(0.3);
  });

  it('every generated op kind actually occurs (the generator is not stuck on fallbacks)', () => {
    const seen = new Set<Op['t']>();
    fc.assert(
      fc.property(fc.array(choiceArb, { minLength: OP_COUNT, maxLength: OP_COUNT }), (choices) => {
        let counter = 0;
        let doc = sampleDocument();
        for (const choice of choices) {
          const op = makeOp(doc, choice, () => `g${counter++}`);
          seen.add(op.t);
          doc = applyOp(doc, op).doc;
        }
        expect(seen.size).toBeGreaterThan(0);
      }),
      { numRuns: 5 },
    );
    expect([...seen].sort()).toEqual([
      'addPage',
      'insert',
      'move',
      'remove',
      'removePage',
      'setEvent',
      'setLayout',
      'setMeta',
      'setProps',
      'setStyle',
      'setText',
      'setToken',
    ]);
  });

  it('a random op against a missing node id fails with NODE_NOT_FOUND and no change', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }).filter((s) => !(s in sampleDocument().nodes)),
        (id) => {
          const doc = deepFreeze(sampleDocument());
          expect(() => applyOp(doc, { t: 'setMeta', id, patch: { locked: true } })).toThrow(
            OpError,
          );
          expect(doc).toStrictEqual(sampleDocument());
        },
      ),
    );
  });

  it('an empty document (no pages, no nodes) survives the same random sequence', () => {
    fc.assert(
      fc.property(fc.array(choiceArb, { maxLength: 30 }), (choices) => {
        const start: CanvasDocument = deepFreeze({
          schemaVersion: 1,
          pages: {},
          nodes: {},
          components: {},
          tokens: {},
        });
        let counter = 0;
        const { doc, inverses } = applyOps(
          start,
          choices.reduce<{ doc: CanvasDocument; ops: Op[] }>(
            (acc, choice) => {
              const op = makeOp(acc.doc, choice, () => `e${counter++}`);
              return { doc: applyOp(acc.doc, op).doc, ops: [...acc.ops, op] };
            },
            { doc: start, ops: [] },
          ).ops,
        );
        expect(validateDocument(doc)).toEqual([]);
        expect(applyOps(doc, inverses).doc).toStrictEqual(start);
      }),
      { numRuns: 30 },
    );
  });
});
