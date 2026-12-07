import { describe, expect, it } from 'vitest';
import {
  collectSubtree,
  createEmptyDocument,
  findParent,
  isTokenRef,
  rootIds,
  tokenUsages,
} from './document';
import { OpError } from './errors';
import { createSequentialIdGenerator } from './id';
import { documentSchema } from './schema';
import { node, sampleDocument } from './test-helpers';
import type { CanvasDocument } from './types';
import { validateDocument } from './validate';

describe('createEmptyDocument', () => {
  it('has one Home page at / whose root is an empty frame, with injected ids', () => {
    const doc = createEmptyDocument({ idGenerator: createSequentialIdGenerator() });
    expect(doc).toStrictEqual({
      schemaVersion: 1,
      pages: { p_1: { id: 'p_1', name: 'Home', route: '/', root: 'n_1' } },
      nodes: {
        n_1: {
          id: 'n_1',
          kind: 'frame',
          props: {},
          layout: {
            mode: 'stack',
            direction: 'column',
            gap: 0,
            align: 'stretch',
            justify: 'start',
            wrap: false,
          },
          style: {},
          children: [],
        },
      },
      components: {},
      tokens: {},
    });
  });

  it('is schema-valid and passes validateDocument with default random ids', () => {
    const doc = createEmptyDocument();
    expect(documentSchema.safeParse(doc).success).toBe(true);
    expect(validateDocument(doc)).toEqual([]);
    const [page] = Object.values(doc.pages);
    expect(page?.root).toMatch(/^n_[0-9a-f]{12}$/);
    expect(page?.id).toMatch(/^p_[0-9a-f]{12}$/);
  });

  it('surfaces an id generator that returns a bad prefix', () => {
    expect(() =>
      createEmptyDocument({
        idGenerator: () => {
          throw new TypeError('bad');
        },
      }),
    ).toThrow(TypeError);
  });
});

describe('findParent', () => {
  const doc = sampleDocument();

  it('returns the parent id of a child', () => {
    expect(findParent(doc, 'title')).toBe('hero');
    expect(findParent(doc, 'hero')).toBe('root');
  });

  it('returns undefined for a root or an unknown id', () => {
    expect(findParent(doc, 'root')).toBeUndefined();
    expect(findParent(doc, 'nope')).toBeUndefined();
    expect(findParent(doc, '')).toBeUndefined();
  });
});

describe('collectSubtree', () => {
  const doc = sampleDocument();

  it('returns the node and its descendants in pre-order', () => {
    expect(collectSubtree(doc, 'root').map((n) => n.id)).toEqual([
      'root',
      'hero',
      'title',
      'cta',
      'free',
      'caption',
    ]);
  });

  it('returns just the node for a leaf', () => {
    expect(collectSubtree(doc, 'caption')).toEqual([doc.nodes['caption']]);
  });

  it('throws NODE_NOT_FOUND for an unknown id or a missing child', () => {
    expect(() => collectSubtree(doc, 'nope')).toThrow(OpError);
    const broken: CanvasDocument = {
      ...doc,
      nodes: { ...doc.nodes, free: node('free', { children: ['ghost'] }) },
    };
    expect(() => collectSubtree(broken, 'free')).toThrow(/NODE_NOT_FOUND/);
  });

  it('throws CYCLE instead of looping on a cyclic document', () => {
    const cyclic: CanvasDocument = {
      ...doc,
      nodes: { ...doc.nodes, free: node('free', { children: ['root'] }) },
    };
    expect(() => collectSubtree(cyclic, 'root')).toThrow(/CYCLE/);
  });
});

describe('rootIds', () => {
  it('contains page and component roots', () => {
    const doc: CanvasDocument = {
      ...sampleDocument(),
      components: { c: { id: 'c', name: 'C', root: 'free', props: [] } },
    };
    expect([...rootIds(doc)].sort()).toEqual(['free', 'root']);
  });

  it('is empty for a document without pages', () => {
    expect(
      rootIds({ schemaVersion: 1, pages: {}, nodes: {}, components: {}, tokens: {} }).size,
    ).toBe(0);
  });
});

describe('isTokenRef', () => {
  it.each([
    [{ token: 'a' }, true],
    [{ token: 'a', x: 1 }, false],
    [{ token: 1 }, false],
    [null, false],
    [['token'], false],
    ['token', false],
    [{}, false],
  ])('%j → %s', (value, expected) => {
    expect(isTokenRef(value)).toBe(expected);
  });
});

describe('tokenUsages', () => {
  const doc = sampleDocument();

  it('lists every place a token is used: style, layout, states, props', () => {
    const withProp: CanvasDocument = {
      ...doc,
      nodes: {
        ...doc.nodes,
        cta: { ...doc.nodes['cta']!, props: { tone: { token: 'color.primary' } } },
      },
    };
    expect(tokenUsages(withProp, 'color.primary')).toEqual([
      { nodeId: 'hero', path: ['states', 'hover', 'background'] },
      { nodeId: 'title', path: ['style', 'color'] },
      { nodeId: 'cta', path: ['props', 'tone'] },
    ]);
    expect(tokenUsages(doc, 'space.4')).toEqual([
      { nodeId: 'hero', path: ['style', 'paddingTop'] },
      { nodeId: 'hero', path: ['layout', 'gap'] },
    ]);
  });

  it('finds responsive usages', () => {
    const responsive: CanvasDocument = {
      ...doc,
      nodes: {
        ...doc.nodes,
        free: node('free', { responsive: { mobile: { color: { token: 'c' } } } }),
      },
    };
    expect(tokenUsages(responsive, 'c')).toEqual([
      { nodeId: 'free', path: ['responsive', 'mobile', 'color'] },
    ]);
  });

  it('returns an empty array for an unused or unknown token and for an empty document', () => {
    expect(tokenUsages(doc, 'font.body')).toEqual([]);
    expect(tokenUsages(doc, 'nope')).toEqual([]);
    expect(
      tokenUsages({ schemaVersion: 1, pages: {}, nodes: {}, components: {}, tokens: {} }, 'x'),
    ).toEqual([]);
  });
});
