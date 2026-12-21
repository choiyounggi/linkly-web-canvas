import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { component, pack } from './test-helpers';
import type { ComponentManifest, PropSpec } from './types';
import {
  diffPackManifests,
  isEmptyPackDiff,
  upgradeImpact,
  type PackManifestDiff,
} from './upgrade';

const props = (record: Record<string, PropSpec>): Partial<ComponentManifest> => ({ props: record });

const CARD_V1 = component('Card', {
  ...props({
    title: { type: 'text' },
    tone: { type: 'enum', options: ['plain', 'loud', 'quiet'], default: 'plain' },
    count: { type: 'number' },
  }),
  canHaveChildren: true,
});

const EMPTY_DIFF: PackManifestDiff = {
  removedComponents: [],
  removedProps: [],
  changedPropTypes: [],
  removedEnumOptions: [],
  removedSlots: [],
};

describe('diffPackManifests', () => {
  it('lists a prop the new version no longer has', () => {
    const after = component('Card', {
      ...props({
        tone: { type: 'enum', options: ['plain', 'loud', 'quiet'] },
        count: { type: 'number' },
      }),
      canHaveChildren: true,
    });
    const diff = diffPackManifests(pack('p', [CARD_V1]), pack('p', [after], { version: '2.0.0' }));
    expect(diff).toEqual({ ...EMPTY_DIFF, removedProps: [{ component: 'Card', prop: 'title' }] });
    expect(isEmptyPackDiff(diff)).toBe(false);
  });

  it('lists enum options that went away, in the old order, as a breaking change', () => {
    const after = component('Card', {
      ...props({
        title: { type: 'text' },
        tone: { type: 'enum', options: ['plain'] },
        count: { type: 'number' },
      }),
      canHaveChildren: true,
    });
    const diff = diffPackManifests(pack('p', [CARD_V1]), pack('p', [after]));
    expect(diff.removedEnumOptions).toEqual([
      { component: 'Card', prop: 'tone', options: ['loud', 'quiet'] },
    ]);
    expect(isEmptyPackDiff(diff)).toBe(false);
  });

  it('gives empty lists for the same pack, and for added components, props and options', () => {
    expect(diffPackManifests(pack('p', [CARD_V1]), pack('p', [CARD_V1]))).toEqual(EMPTY_DIFF);
    expect(diffPackManifests(pack('p'), pack('p'))).toEqual(EMPTY_DIFF);
    const grown = component('Card', {
      ...props({
        title: { type: 'text' },
        tone: { type: 'enum', options: ['plain', 'loud', 'quiet', 'new'] },
        count: { type: 'number' },
        extra: { type: 'boolean' },
      }),
      canHaveChildren: true,
    });
    const diff = diffPackManifests(pack('p', [CARD_V1]), pack('p', [grown, component('New')]));
    expect(diff).toEqual(EMPTY_DIFF);
    expect(isEmptyPackDiff(diff)).toBe(true);
  });

  it('lists removed components, changed prop types and removed slots', () => {
    const before = pack('p', [
      CARD_V1,
      component('Gone'),
      component('Panel', {
        ...props({ header: { type: 'slot' }, body: { type: 'text' } }),
        slots: { footer: {} },
        canHaveChildren: true,
      }),
    ]);
    const after = pack('p', [
      component('Card', {
        ...props({
          title: { type: 'text' },
          tone: { type: 'enum', options: ['plain', 'loud', 'quiet'] },
          count: { type: 'text' },
        }),
        canHaveChildren: false,
      }),
      component('Panel', { ...props({ body: { type: 'text' } }), canHaveChildren: true }),
    ]);
    expect(diffPackManifests(before, after)).toEqual({
      removedComponents: ['Gone'],
      removedProps: [],
      changedPropTypes: [{ component: 'Card', prop: 'count', from: 'number', to: 'text' }],
      removedEnumOptions: [],
      removedSlots: [
        { component: 'Card', slot: 'children' },
        { component: 'Panel', slot: 'footer' },
        { component: 'Panel', slot: 'header' },
      ],
    });
  });

  it('sorts every list by component and then name, whatever order the packs list them in', () => {
    const v1 = (name: string) =>
      component(name, { ...props({ b: { type: 'text' }, a: { type: 'text' } }) });
    const v2 = (name: string) => component(name, { ...props({}) });
    const forward = diffPackManifests(
      pack('p', [v1('Zeta'), v1('Alpha'), component('Yy'), component('Bb')]),
      pack('p', [v2('Alpha'), v2('Zeta')]),
    );
    const backward = diffPackManifests(
      pack('p', [component('Bb'), v1('Alpha'), component('Yy'), v1('Zeta')]),
      pack('p', [v2('Zeta'), v2('Alpha')]),
    );
    expect(forward).toEqual(backward);
    expect(forward.removedComponents).toEqual(['Bb', 'Yy']);
    expect(forward.removedProps).toEqual([
      { component: 'Alpha', prop: 'a' },
      { component: 'Alpha', prop: 'b' },
      { component: 'Zeta', prop: 'a' },
      { component: 'Zeta', prop: 'b' },
    ]);
  });
});

// ---- upgradeImpact ----

const frame = (id: string, children: string[] = []): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: { mode: 'free' },
  style: {},
  children,
});

const instance = (
  id: string,
  packId: string,
  name: string,
  nodeProps: CanvasNode['props'] = {},
  children: string[] = [],
): CanvasNode => ({
  id,
  kind: 'instance',
  component: { source: 'pack', pack: packId, name },
  props: nodeProps,
  layout: { mode: 'none' },
  style: {},
  children,
});

function documentWith(pageNodes: CanvasNode[], componentNodes: CanvasNode[] = []): CanvasDocument {
  const nodes: Record<string, CanvasNode> = {};
  const root = frame(
    'root',
    pageNodes.map((node) => node.id),
  );
  for (const node of [root, ...pageNodes]) nodes[node.id] = node;
  const doc: CanvasDocument = {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name: 'Home', route: '/', root: 'root' } },
    nodes,
    components: {},
    tokens: {},
  };
  if (componentNodes.length > 0) {
    const croot = frame(
      'croot',
      componentNodes.map((node) => node.id),
    );
    for (const node of [croot, ...componentNodes]) nodes[node.id] = node;
    doc.components = { c1: { id: 'c1', name: 'Hero', root: 'croot', props: [] } };
  }
  return doc;
}

const DIFF: PackManifestDiff = {
  removedComponents: ['Gone'],
  removedProps: [{ component: 'Card', prop: 'title' }],
  changedPropTypes: [{ component: 'Card', prop: 'count', from: 'number', to: 'text' }],
  removedEnumOptions: [{ component: 'Card', prop: 'tone', options: ['loud'] }],
  removedSlots: [
    { component: 'Card', slot: 'children' },
    { component: 'Card', slot: 'footer' },
  ],
};

describe('upgradeImpact', () => {
  it('lists only nodes that have a value for a removed prop', () => {
    const doc = documentWith([
      instance('a', 'p', 'Card', { title: '안녕' }),
      instance('b', 'p', 'Card', {}),
      instance('c', 'p', 'Card', { tone: 'plain' }),
    ]);
    expect(upgradeImpact(doc, 'p', DIFF)).toEqual([
      {
        nodeId: 'a',
        component: 'Card',
        owner: { kind: 'page', id: 'p1', name: 'Home' },
        problems: [{ kind: 'prop-removed', prop: 'title' }],
      },
    ]);
  });

  it('finds nodes inside a local component original too, after the pages', () => {
    const doc = documentWith(
      [instance('a', 'p', 'Card', { count: 3 })],
      [instance('inner', 'p', 'Card', { tone: 'loud' })],
    );
    expect(upgradeImpact(doc, 'p', DIFF)).toEqual([
      {
        nodeId: 'a',
        component: 'Card',
        owner: { kind: 'page', id: 'p1', name: 'Home' },
        problems: [{ kind: 'prop-type-changed', prop: 'count', from: 'number', to: 'text' }],
      },
      {
        nodeId: 'inner',
        component: 'Card',
        owner: { kind: 'component', id: 'c1', name: 'Hero' },
        problems: [{ kind: 'enum-option-removed', prop: 'tone', value: 'loud' }],
      },
    ]);
  });

  it("leaves out another pack's nodes with the same component name", () => {
    const doc = documentWith([
      instance('mine', 'p', 'Gone'),
      instance('theirs', 'other', 'Card', { title: 'x' }),
      instance('theirsGone', 'other', 'Gone'),
    ]);
    expect(upgradeImpact(doc, 'p', DIFF).map((entry) => entry.nodeId)).toEqual(['mine']);
    expect(upgradeImpact(doc, 'p', DIFF)[0]?.problems).toEqual([{ kind: 'component-removed' }]);
  });

  it('reports a removed children slot only when the node has children, and never a token value as an option', () => {
    const doc = documentWith([
      instance('full', 'p', 'Card', { tone: { token: 'tone.main' } }, ['kid']),
      frame('kid'),
      instance('empty', 'p', 'Card', { tone: 'plain' }),
    ]);
    expect(upgradeImpact(doc, 'p', DIFF)).toEqual([
      {
        nodeId: 'full',
        component: 'Card',
        owner: { kind: 'page', id: 'p1', name: 'Home' },
        problems: [{ kind: 'slot-removed', slot: 'children' }],
      },
    ]);
  });

  it('gives [] for an empty diff, an empty document, and a pack nobody uses', () => {
    const doc = documentWith([instance('a', 'p', 'Card', { title: 'x', tone: 'loud' })]);
    expect(upgradeImpact(doc, 'p', EMPTY_DIFF)).toEqual([]);
    expect(upgradeImpact(documentWith([]), 'p', DIFF)).toEqual([]);
    expect(upgradeImpact(doc, 'unused', DIFF)).toEqual([]);
  });
});
