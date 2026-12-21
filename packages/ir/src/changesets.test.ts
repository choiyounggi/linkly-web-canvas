import { describe, expect, it } from 'vitest';
import {
  CHANGE_SET_IDLE_MS,
  clipEventLabel,
  EVENT_LABEL_MAX,
  groupChangeSets,
  isStructuralOp,
  opImpact,
  opTypesLabel,
  STRUCTURAL_OP_TYPES,
  type OpLogEntry,
} from './changesets';
import type { CanvasNode, Op } from './types';

const MIN = 60_000;
const node = (id: string): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: { mode: 'none' },
  style: {},
  children: [],
});
const style = (id: string): Op => ({ t: 'setStyle', id, patch: { opacity: 0.5 } });
const text = (id: string): Op => ({ t: 'setText', id, text: 'x' });
const token = (name: string): Op => ({
  t: 'setToken',
  name,
  value: { type: 'color', value: '#000' },
});

/** Builds a log: each edit gets the next seqs; `at` defaults to one second apart. */
function logOf(
  edits: { id: string; label?: string | null; ops: Op[]; at?: number }[],
): OpLogEntry[] {
  const out: OpLogEntry[] = [];
  let seq = 0;
  for (const edit of edits) {
    for (const op of edit.ops) {
      seq += 1;
      out.push({
        seq,
        op,
        eventId: edit.id,
        label: edit.label === undefined ? `편집 ${edit.id}` : edit.label,
        at: edit.at ?? seq * 1000,
      });
    }
  }
  return out;
}

describe('STRUCTURAL_OP_TYPES', () => {
  it('holds exactly the component, token and pack ops', () => {
    expect([...STRUCTURAL_OP_TYPES].sort()).toEqual(
      [
        'addComponent',
        'removeComponent',
        'renameToken',
        'setComponent',
        'setPack',
        'setToken',
      ].sort(),
    );
    expect(isStructuralOp(token('a'))).toBe(true);
    expect(isStructuralOp(style('n'))).toBe(false);
  });
});

describe('groupChangeSets', () => {
  it('makes three sets of style×3 → setToken → setText, the middle one structural', () => {
    const log = logOf([
      { id: 'e1', ops: [style('a')] },
      { id: 'e2', ops: [style('a')] },
      { id: 'e3', ops: [style('b')] },
      { id: 'e4', label: '토큰 수정', ops: [token('color.primary')] },
      { id: 'e5', ops: [text('c')] },
    ]);
    const sets = groupChangeSets(log, [], 10_000);
    expect(sets.map((s) => [s.kind, s.firstSeq, s.lastSeq, s.closed])).toEqual([
      ['edit', 1, 3, true],
      ['structural', 4, 4, true],
      ['edit', 5, 5, false],
    ]);
    expect(sets[0]).toMatchObject({
      id: '1',
      name: '편집 e1 외 2개',
      opCount: 3,
      startedAt: 1000,
      endedAt: 3000,
      impact: { nodes: ['a', 'b'], components: [], tokens: [], packs: [] },
    });
    expect(sets[1]).toMatchObject({ name: '토큰 수정', impact: { tokens: ['color.primary'] } });
  });

  it('starts a new set after exactly 5 idle minutes but not after 4:59', () => {
    const at = (ms: number) => ms;
    const sameSet = groupChangeSets(
      logOf([
        { id: 'a', ops: [style('n')], at: at(0) },
        { id: 'b', ops: [style('n')], at: at(CHANGE_SET_IDLE_MS - 1000) },
      ]),
      [],
      CHANGE_SET_IDLE_MS - 1000,
    );
    expect(sameSet).toHaveLength(1);
    expect(sameSet[0]?.opCount).toBe(2);

    const split = groupChangeSets(
      logOf([
        { id: 'a', ops: [style('n')], at: at(0) },
        { id: 'b', ops: [style('n')], at: at(CHANGE_SET_IDLE_MS) },
      ]),
      [],
      CHANGE_SET_IDLE_MS,
    );
    expect(split.map((s) => [s.firstSeq, s.closed])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('closes the last set once now is 5 minutes past its last op, not before', () => {
    const log = logOf([{ id: 'a', ops: [style('n')], at: 0 }]);
    expect(groupChangeSets(log, [], CHANGE_SET_IDLE_MS - 1)[0]?.closed).toBe(false);
    expect(groupChangeSets(log, [], CHANGE_SET_IDLE_MS)[0]?.closed).toBe(true);
    expect(groupChangeSets(log, [], 5 * MIN, 1000)[0]?.closed).toBe(true);
  });

  it('starts a new set for an edit after a close, and a close marks the last set closed', () => {
    const log = logOf([
      { id: 'a', ops: [style('n'), style('m')] },
      { id: 'b', ops: [style('n')] },
    ]);
    const sets = groupChangeSets(log, [2], 4000);
    expect(sets.map((s) => [s.firstSeq, s.lastSeq, s.closed])).toEqual([
      [1, 2, true],
      [3, 3, false],
    ]);
    expect(groupChangeSets(log, [2, 3], 4000).at(-1)?.closed).toBe(true);
    // The same close twice changes nothing.
    expect(groupChangeSets(log, [2, 2], 4000)).toEqual(sets);
    // A close before the previous edit's end does not cut between the two edits.
    expect(groupChangeSets(log, [1], 4000)).toHaveLength(1);
  });

  it('does not cut at a close on the next edit’s first seq: it closes after that edit', () => {
    const log = logOf([
      { id: 'a', ops: [style('n')] },
      { id: 'b', ops: [style('n')] },
    ]);
    expect(groupChangeSets(log, [2], 3000)).toEqual([
      expect.objectContaining({ firstSeq: 1, lastSeq: 2, closed: true }),
    ]);
  });

  it('counts one edit split across two batches as one edit', () => {
    const log = logOf([
      { id: 'big', label: '붙여넣기', ops: [style('a'), style('b')] },
      { id: 'next', ops: [style('c')] },
    ]);
    // The same eventId arriving in two stored batches is still one run.
    const sets = groupChangeSets(log, [], 4000);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.name).toBe('붙여넣기 외 1개');
  });

  it('makes a structural edit its own set even when its other ops are plain', () => {
    const add: Op = {
      t: 'addComponent',
      component: { id: 'card', name: 'Card', root: 'r', props: [] },
      nodes: [node('r'), node('t')],
    };
    const sets = groupChangeSets(
      logOf([
        { id: 'a', ops: [style('x')] },
        { id: 'make', label: '컴포넌트로 만들기', ops: [add, { t: 'remove', id: 'x' }] },
        { id: 'c', ops: [style('y')] },
      ]),
      [],
      5000,
    );
    expect(sets.map((s) => [s.kind, s.name, s.opCount])).toEqual([
      ['edit', '편집 a', 1],
      ['structural', '컴포넌트로 만들기', 2],
      ['edit', '편집 c', 1],
    ]);
    expect(sets[1]?.impact).toEqual({
      nodes: ['r', 't', 'x'],
      components: ['card'],
      tokens: [],
      packs: [],
    });
  });

  it('names a set of old rows (label null) by its op types', () => {
    const sets = groupChangeSets(
      logOf([{ id: 'batch:1', label: null, ops: [style('a'), text('a')] }]),
      [],
      3000,
    );
    expect(sets[0]?.name).toBe('setStyle, setText');
  });

  it('returns an empty list for an empty log, and one set for a single op', () => {
    expect(groupChangeSets([], [5], 0)).toEqual([]);
    const one = groupChangeSets(logOf([{ id: 'a', ops: [style('n')] }]), [], 1000);
    expect(one).toEqual([
      {
        id: '1',
        name: '편집 a',
        kind: 'edit',
        firstSeq: 1,
        lastSeq: 1,
        opCount: 1,
        startedAt: 1000,
        endedAt: 1000,
        closed: false,
        impact: { nodes: ['n'], components: [], tokens: [], packs: [] },
      },
    ]);
  });
});

describe('opImpact', () => {
  it('reads nodes, components, tokens and packs from each op', () => {
    expect(opImpact({ t: 'insert', parent: 'p', index: 0, nodes: [node('a'), node('b')] })).toEqual(
      { nodes: ['a', 'b'], components: [], tokens: [], packs: [] },
    );
    expect(opImpact({ t: 'move', id: 'a', parent: 'p', index: 1 }).nodes).toEqual(['a']);
    expect(opImpact({ t: 'setComponent', id: 'c', patch: { name: 'N' } }).components).toEqual([
      'c',
    ]);
    expect(opImpact({ t: 'renameToken', from: 'a', to: 'b' }).tokens).toEqual(['a', 'b']);
    expect(opImpact({ t: 'setPack', id: '@mui/material', ref: null }).packs).toEqual([
      '@mui/material',
    ]);
    expect(
      opImpact({
        t: 'addPage',
        page: { id: 'p2', name: 'Two', route: '/two', root: 'r2' },
        nodes: [node('r2')],
      }).nodes,
    ).toEqual(['r2']);
  });

  it.each<Op>([
    { t: 'remove', id: 'n' },
    { t: 'move', id: 'n', parent: 'p', index: 0 },
    { t: 'setStyle', id: 'n', patch: { opacity: 1 } },
    { t: 'setLayout', id: 'n', layout: { mode: 'free' } },
    { t: 'setText', id: 'n', text: null },
    { t: 'setProps', id: 'n', patch: { a: 1 } },
    { t: 'setEvent', id: 'n', event: 'onClick', handler: 'go' },
    { t: 'setMeta', id: 'n', patch: { name: 'Hero' } },
  ])('names the node of $t', (op) => {
    expect(opImpact(op)).toEqual({ nodes: ['n'], components: [], tokens: [], packs: [] });
  });

  it('touches nothing it can name for removePage', () => {
    expect(opImpact({ t: 'removePage', id: 'p' })).toEqual({
      nodes: [],
      components: [],
      tokens: [],
      packs: [],
    });
  });
});

describe('labels', () => {
  it('lists op types and clips long labels to EVENT_LABEL_MAX', () => {
    expect(opTypesLabel([style('a'), token('t')])).toBe('setStyle, setToken');
    const long = opTypesLabel(Array.from({ length: 50 }, () => style('a')));
    expect(long).toHaveLength(EVENT_LABEL_MAX);
    expect(long.endsWith('…')).toBe(true);
  });

  it('keeps a label at the limit and never splits a surrogate pair', () => {
    expect(clipEventLabel('a'.repeat(EVENT_LABEL_MAX))).toBe('a'.repeat(EVENT_LABEL_MAX));
    const emoji = `${'a'.repeat(EVENT_LABEL_MAX - 2)}😀😀`;
    const clipped = clipEventLabel(emoji);
    expect(clipped.length).toBeLessThanOrEqual(EVENT_LABEL_MAX);
    expect(clipped).toBe(`${'a'.repeat(EVENT_LABEL_MAX - 2)}…`);
    expect(clipEventLabel('')).toBe('');
  });
});
