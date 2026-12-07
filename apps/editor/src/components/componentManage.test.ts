import { applyOps, OpError, type CanvasDocument, type CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { frame, text } from '../store/testDocument';
import {
  exposeOp,
  moreExposeCandidates,
  overridesOf,
  renamePropOp,
  unexposeOp,
  wouldContainItself,
} from './componentManage';

const inst = (id: string, component: string, props: Record<string, unknown> = {}): CanvasNode =>
  frame(id, {
    kind: 'instance',
    component: { source: 'local', id: component },
    layout: { mode: 'none' },
    props,
  });

/**
 * Page Home: root ─ i1 (title "Bob"), i2, i3 (title "Carol", named "Third row")
 * UserRow (c_row): cr (background #fff) ─ cr_t (text "Hi"), cr_s (text "Sub"); exposes title → cr_t
 * Card (c_card): cd ─ cd_i (UserRow, title "Dan")
 * Outer (c_outer): co ─ co_i (Card)
 * Empty (c_empty): ce
 */
function makeDoc(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: frame('root', { children: ['i1', 'i2', 'i3'] }),
      i1: inst('i1', 'c_row', { title: 'Bob' }),
      i2: inst('i2', 'c_row'),
      i3: inst('i3', 'c_row', { title: 'Carol' }),
      cr: frame('cr', { style: { background: '#ffffff' }, children: ['cr_t', 'cr_s'] }),
      cr_t: text('cr_t', 'Hi'),
      cr_s: text('cr_s', 'Sub'),
      cd: frame('cd', { children: ['cd_i'] }),
      cd_i: inst('cd_i', 'c_row', { title: 'Dan' }),
      co: frame('co', { children: ['co_i'] }),
      co_i: inst('co_i', 'c_card'),
      ce: frame('ce'),
    },
    components: {
      c_row: {
        id: 'c_row',
        name: 'UserRow',
        root: 'cr',
        props: [{ name: 'title', target: { node: 'cr_t', field: 'text' } }],
      },
      c_card: { id: 'c_card', name: 'Card', root: 'cd', props: [] },
      c_outer: { id: 'c_outer', name: 'Outer', root: 'co', props: [] },
      c_empty: { id: 'c_empty', name: 'Empty', root: 'ce', props: [] },
    },
    tokens: {},
  };
}

describe('wouldContainItself', () => {
  it('is true for the component itself and for ones holding its instance, directly or nested', () => {
    const doc = makeDoc();
    expect(wouldContainItself(doc, 'c_row', 'c_row')).toBe(true);
    expect(wouldContainItself(doc, 'c_row', 'c_card')).toBe(true);
    expect(wouldContainItself(doc, 'c_row', 'c_outer')).toBe(true);
  });

  it('is false for components that do not lead back to the owner', () => {
    const doc = makeDoc();
    expect(wouldContainItself(doc, 'c_row', 'c_empty')).toBe(false);
    // Card holds UserRow, not the other way round: UserRow inside Card is fine.
    expect(wouldContainItself(doc, 'c_card', 'c_row')).toBe(false);
  });

  it('ends on a missing component, a missing child and an existing cycle', () => {
    const doc = makeDoc();
    expect(wouldContainItself(doc, 'c_row', 'gone')).toBe(false);
    doc.nodes.ce = frame('ce', { children: ['missing'] });
    expect(wouldContainItself(doc, 'c_row', 'c_empty')).toBe(false);
    // A broken document where Card and Outer hold each other.
    doc.nodes.cd = frame('cd', { children: ['cd_i', 'cd_o'] });
    doc.nodes.cd_o = inst('cd_o', 'c_outer');
    expect(wouldContainItself(doc, 'c_empty', 'c_outer')).toBe(false);
  });
});

describe('overridesOf', () => {
  it('lists each overriding instance with its place, layer name and value', () => {
    const doc = makeDoc();
    doc.nodes.i3 = { ...doc.nodes.i3!, meta: { name: 'Third row' } };
    expect(overridesOf(doc, 'c_row', 'title')).toEqual([
      { id: 'i1', place: 'Home', layer: 'UserRow', value: 'Bob' },
      { id: 'i3', place: 'Home', layer: 'Third row', value: 'Carol' },
      { id: 'cd_i', place: 'Card 원본', layer: 'UserRow', value: 'Dan' },
    ]);
  });

  it('is empty when no instance overrides the prop, or the component is unknown', () => {
    expect(overridesOf(makeDoc(), 'c_row', 'subtitle')).toEqual([]);
    expect(overridesOf(makeDoc(), 'nope', 'title')).toEqual([]);
  });

  it('names a token or data binding override instead of printing the object', () => {
    const doc = makeDoc();
    doc.nodes.i1 = inst('i1', 'c_row', { title: { token: 'color.brand' } });
    doc.nodes.i3 = inst('i3', 'c_row', { title: { bind: 'user.name' } });
    expect(overridesOf(doc, 'c_row', 'title').map((row) => row.value)).toEqual([
      '토큰 color.brand',
      '데이터 user.name',
      'Dan',
    ]);
  });

  it('shortens a long value', () => {
    const doc = makeDoc();
    doc.nodes.i1 = inst('i1', 'c_row', { title: 'x'.repeat(40) });
    expect(overridesOf(doc, 'c_row', 'title')[0]?.value).toBe(`${'x'.repeat(24)}…`);
  });
});

describe('renamePropOp', () => {
  it('renames the prop and moves every override to the new key; its inverse moves them back', () => {
    const doc = makeDoc();
    const op = renamePropOp(doc, doc.components.c_row!, 'title', 'heading');
    const { doc: next, inverses } = applyOps(doc, [op]);
    expect(next.components.c_row!.props).toEqual([
      { name: 'heading', target: { node: 'cr_t', field: 'text' } },
    ]);
    expect(next.nodes.i1!.props).toEqual({ heading: 'Bob' });
    expect(next.nodes.i2!.props).toEqual({});
    expect(next.nodes.cd_i!.props).toEqual({ heading: 'Dan' });

    const back = applyOps(next, inverses).doc;
    expect(back.components.c_row).toEqual(doc.components.c_row);
    expect(back.nodes.i1!.props).toEqual({ title: 'Bob' });
    expect(back.nodes.cd_i!.props).toEqual({ title: 'Dan' });
  });

  it('carries no instance patch when nothing overrides the prop', () => {
    const doc = makeDoc();
    for (const id of ['i1', 'i3', 'cd_i']) doc.nodes[id] = { ...doc.nodes[id]!, props: {} };
    expect(renamePropOp(doc, doc.components.c_row!, 'title', 'heading')).toEqual({
      t: 'setComponent',
      id: 'c_row',
      patch: { props: [{ name: 'heading', target: { node: 'cr_t', field: 'text' } }] },
    });
  });

  it('is refused by the IR for a name that is not a valid prop name', () => {
    const doc = makeDoc();
    const op = renamePropOp(doc, doc.components.c_row!, 'title', 'class');
    expect(() => applyOps(doc, [op])).toThrow(OpError);
  });
});

describe('unexposeOp and exposeOp', () => {
  it('unexposing drops the prop and its overrides; undo brings both back', () => {
    const doc = makeDoc();
    const { doc: next, inverses } = applyOps(doc, [unexposeOp(doc.components.c_row!, 'title')]);
    expect(next.components.c_row!.props).toEqual([]);
    expect(next.nodes.i1!.props).toEqual({});
    const back = applyOps(next, inverses).doc;
    expect(back.nodes.i1!.props).toEqual({ title: 'Bob' });
    expect(back.components.c_row!.props).toHaveLength(1);
  });

  it('exposing appends after the existing props', () => {
    const doc = makeDoc();
    const added = [{ name: 'sub', target: { node: 'cr_s', field: 'text' as const } }];
    const next = applyOps(doc, [exposeOp(doc.components.c_row!, added)]).doc;
    expect(next.components.c_row!.props.map((prop) => prop.name)).toEqual(['title', 'sub']);
  });

  it('exposing a node outside the tree is refused by the IR', () => {
    const doc = makeDoc();
    const added = [{ name: 'other', target: { node: 'ce', field: 'style.color' as const } }];
    expect(() => applyOps(doc, [exposeOp(doc.components.c_row!, added)])).toThrow(OpError);
  });
});

describe('moreExposeCandidates', () => {
  it('leaves out values already exposed', () => {
    const doc = makeDoc();
    const fields = moreExposeCandidates(doc, doc.components.c_row!, null).map(
      (c) => `${c.node}:${c.field}`,
    );
    expect(fields).toEqual(['cr:style.background', 'cr_s:text']);
  });

  it('renames a default name the component already uses', () => {
    const doc = makeDoc();
    const component = {
      ...doc.components.c_row!,
      props: [{ name: 'subText', target: { node: 'cr_t', field: 'text' as const } }],
    };
    const names = moreExposeCandidates(doc, component, null).map((c) => c.defaultName);
    expect(names).toContain('subText2');
    expect(names).not.toContain('subText');
  });

  it('is empty when every value is exposed', () => {
    const doc = makeDoc();
    const component = {
      ...doc.components.c_row!,
      props: [
        { name: 'title', target: { node: 'cr_t', field: 'text' as const } },
        { name: 'sub', target: { node: 'cr_s', field: 'text' as const } },
        { name: 'bg', target: { node: 'cr', field: 'style.background' as const } },
      ],
    };
    expect(moreExposeCandidates(doc, component, null)).toEqual([]);
  });
});
