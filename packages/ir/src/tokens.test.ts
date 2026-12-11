import { describe, expect, it } from 'vitest';
import { OpError, type OpErrorCode } from './errors';
import { applyOp, applyOps } from './ops';
import { opSchema } from './schema';
import { deepFreeze, node, sampleDocument, STACK } from './test-helpers';
import {
  describeTokenUsages,
  isValidTokenName,
  TOKEN_NAME_MAX,
  tokenNameClash,
  tokenUsageCounts,
  tokenVarName,
} from './tokens';
import type { CanvasDocument, Op, RenameTokenOp } from './types';
import { parseDocument, validateDocument } from './validate';

const opError = (fn: () => unknown): OpError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error;
    throw error;
  }
  throw new Error('expected an OpError');
};

const expectCode = (fn: () => unknown, code: OpErrorCode): OpError => {
  const error = opError(fn);
  expect(error.code).toBe(code);
  return error;
};

const ref = (token: string) => ({ token });

/**
 * One page (box, a pack instance, a local instance) and component Card with a
 * size axis, all referring to `color.brand` in every place a token can sit.
 */
function everywhereDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: node('root', { children: ['box', 'chip', 'card1'] }),
      box: node('box', {
        layout: { ...STACK, gap: ref('space.4') },
        style: { background: ref('color.brand'), paddingTop: ref('space.4') },
        responsive: { tablet: { color: ref('color.brand') } },
        states: { hover: { borderColor: ref('color.brand') } },
      }),
      chip: node('chip', {
        kind: 'instance',
        component: { source: 'pack', pack: 'kit', name: 'Chip' },
        layout: { mode: 'none' },
        props: { tone: ref('color.brand'), label: 'Hi' },
      }),
      card1: node('card1', {
        kind: 'instance',
        component: { source: 'local', id: 'c1' },
        layout: { mode: 'none' },
        props: { bg: ref('color.brand'), size: 'md' },
      }),
      c_root: node('c_root', {
        style: { color: ref('color.brand') },
        variantStyles: { size: { md: { background: ref('color.brand') } } },
      }),
    },
    components: {
      c1: {
        id: 'c1',
        name: 'Card',
        root: 'c_root',
        props: [{ name: 'bg', target: { node: 'c_root', field: 'style.background' } }],
        variants: [{ name: 'size', options: ['sm', 'md'], default: 'sm' }],
      },
    },
    tokens: {
      'color.brand': { type: 'color', value: '#2357d9' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
    },
  };
}

describe('isValidTokenName', () => {
  it.each(['color.primary', 'space.4', 'color.primary-hover', 'a', '0', 'a.b-c.d'])(
    'accepts %j',
    (name) => {
      expect(isValidTokenName(name)).toBe(true);
    },
  );

  it.each([
    ['uppercase', 'Color.primary'],
    ['a space', 'color primary'],
    ['empty', ''],
    ['two dots', 'color..primary'],
    ['a leading dot', '.color'],
    ['a trailing dash', 'color-'],
    ['an underscore', 'color_primary'],
    ['a non-ASCII letter', 'ü'],
    ['a CSS injection', 'x;}body{'],
  ])('rejects %s (%j)', (_why, name) => {
    expect(isValidTokenName(name)).toBe(false);
  });

  it('accepts 64 characters and rejects 65', () => {
    expect(TOKEN_NAME_MAX).toBe(64);
    expect(isValidTokenName('a'.repeat(64))).toBe(true);
    expect(isValidTokenName('a'.repeat(65))).toBe(false);
  });
});

describe('tokenVarName and tokenNameClash', () => {
  it('turns dots into dashes', () => {
    expect(tokenVarName('color.primary-hover')).toBe('--color-primary-hover');
  });

  it('finds the token that becomes the same CSS variable', () => {
    const tokens = { 'a.b': { type: 'color', value: 'red' } } as const;
    expect(tokenNameClash(tokens, 'a-b')).toBe('a.b');
    expect(tokenNameClash(tokens, 'a.c')).toBeUndefined();
  });

  it('ignores the token itself and `except`, and an empty token set', () => {
    const tokens = { 'a.b': { type: 'color', value: 'red' } } as const;
    expect(tokenNameClash(tokens, 'a.b')).toBeUndefined();
    expect(tokenNameClash(tokens, 'a-b', 'a.b')).toBeUndefined();
    expect(tokenNameClash({}, 'a-b')).toBeUndefined();
  });
});

describe('setToken name rules', () => {
  it('adds a token with a valid name', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next } = applyOp(doc, {
      t: 'setToken',
      name: 'radius.md',
      value: { type: 'number', value: 8, unit: 'px' },
    });
    expect(next.tokens['radius.md']).toEqual({ type: 'number', value: 8, unit: 'px' });
  });

  it.each(['Color.x', 'a..b', 'a'.repeat(65), 'x y'])(
    'refuses to add %j with INVALID_TOKEN_NAME',
    (name) => {
      const doc = deepFreeze(sampleDocument());
      expectCode(
        () => applyOp(doc, { t: 'setToken', name, value: { type: 'color', value: '#000' } }),
        'INVALID_TOKEN_NAME',
      );
    },
  );

  it('refuses a new name that becomes an existing CSS variable, naming both', () => {
    const doc = deepFreeze(sampleDocument());
    const error = expectCode(
      () =>
        applyOp(doc, {
          t: 'setToken',
          name: 'color-primary',
          value: { type: 'color', value: '#000' },
        }),
      'TOKEN_NAME_COLLISION',
    );
    expect(error.message).toContain('"color.primary"');
    expect(error.message).toContain('--color-primary');
  });

  it('deletes a token without checking its name', () => {
    const doc: CanvasDocument = deepFreeze({
      ...sampleDocument(),
      tokens: { Bad: { type: 'string', value: '' } },
    });
    const { doc: next } = applyOp(doc, { t: 'setToken', name: 'Bad', value: null });
    expect(next.tokens).toEqual({});
  });
});

describe('setToken type changes', () => {
  it('refuses to change the type of a token in use, naming where', () => {
    const doc = deepFreeze(sampleDocument());
    const error = expectCode(
      () =>
        applyOp(doc, {
          t: 'setToken',
          name: 'color.primary',
          value: { type: 'string', value: '#000' },
        }),
      'TOKEN_TYPE_IN_USE',
    );
    expect(error.message).toContain('hero.states.hover.background');
    expect(error.message).toContain('title.style.color');
  });

  it('changes the type of a token nobody uses', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next, inverse } = applyOp(doc, {
      t: 'setToken',
      name: 'font.body',
      value: { type: 'number', value: 1, unit: 'none' },
    });
    expect(next.tokens['font.body']).toEqual({ type: 'number', value: 1, unit: 'none' });
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('changes the value of a token in use, keeping its type and unit', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next } = applyOps(doc, [
      { t: 'setToken', name: 'color.primary', value: { type: 'color', value: '#000000' } },
      { t: 'setToken', name: 'space.4', value: { type: 'number', value: 2, unit: 'px' } },
    ]);
    expect(next.tokens['color.primary']).toEqual({ type: 'color', value: '#000000' });
    expect(next.tokens['space.4']).toEqual({ type: 'number', value: 2, unit: 'px' });
  });

  it('refuses to change the unit of a number token in use (px to none), naming where', () => {
    const doc = deepFreeze(sampleDocument());
    const error = expectCode(
      () =>
        applyOp(doc, {
          t: 'setToken',
          name: 'space.4',
          value: { type: 'number', value: 16, unit: 'none' },
        }),
      'TOKEN_TYPE_IN_USE',
    );
    expect(error.message).toContain('stays number px');
    expect(error.message).toContain('hero.layout.gap');
  });

  it('refuses none to px for a unitless token in use', () => {
    const doc = sampleDocument();
    doc.tokens['line.tight'] = { type: 'number', value: 1.2, unit: 'none' };
    doc.nodes['title']!.style.lineHeight = { token: 'line.tight' };
    expectCode(
      () =>
        applyOp(deepFreeze(doc), {
          t: 'setToken',
          name: 'line.tight',
          value: { type: 'number', value: 1.2, unit: 'px' },
        }),
      'TOKEN_TYPE_IN_USE',
    );
  });

  it('changes the unit of a number token nobody uses, and the inverse brings it back', () => {
    const doc = sampleDocument();
    doc.tokens['space.8'] = { type: 'number', value: 32, unit: 'px' };
    const frozen = deepFreeze(doc);
    const { doc: next, inverse } = applyOp(frozen, {
      t: 'setToken',
      name: 'space.8',
      value: { type: 'number', value: 1.5, unit: 'none' },
    });
    expect(next.tokens['space.8']).toEqual({ type: 'number', value: 1.5, unit: 'none' });
    expect(applyOp(next, inverse).doc).toStrictEqual(frozen);
  });
});

describe('renameToken', () => {
  it('is an op the schema accepts, and refuses missing or extra fields', () => {
    expect(opSchema.safeParse({ t: 'renameToken', from: 'a', to: 'b' }).success).toBe(true);
    expect(opSchema.safeParse({ t: 'renameToken', from: 'a' }).success).toBe(false);
    expect(opSchema.safeParse({ t: 'renameToken', from: 'a', to: '' }).success).toBe(false);
    expect(opSchema.safeParse({ t: 'renameToken', from: 'a', to: 'b', x: 1 }).success).toBe(false);
  });

  it('moves the value and rewrites every reference: style, responsive, states, variant styles, layout and props', () => {
    const doc = deepFreeze(everywhereDocument());
    expect(validateDocument(doc)).toEqual([]);
    const { doc: next } = applyOp(doc, {
      t: 'renameToken',
      from: 'color.brand',
      to: 'color.accent',
    });
    expect(next.tokens).toEqual({
      'color.accent': { type: 'color', value: '#2357d9' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
    });
    const accent = ref('color.accent');
    expect(next.nodes['box']?.style.background).toEqual(accent);
    expect(next.nodes['box']?.responsive?.tablet?.color).toEqual(accent);
    expect(next.nodes['box']?.states?.hover?.borderColor).toEqual(accent);
    expect(next.nodes['c_root']?.style.color).toEqual(accent);
    expect(next.nodes['c_root']?.variantStyles?.['size']?.['md']?.background).toEqual(accent);
    expect(next.nodes['chip']?.props['tone']).toEqual(accent);
    expect(next.nodes['card1']?.props['bg']).toEqual(accent);
    expect(JSON.stringify(next)).not.toContain('color.brand');
    expect(validateDocument(next)).toEqual([]);
  });

  it('rewrites a layout reference and leaves nodes without the token as they were', () => {
    const doc = deepFreeze(everywhereDocument());
    const { doc: next } = applyOp(doc, { t: 'renameToken', from: 'space.4', to: 'space.md' });
    expect(next.nodes['box']?.layout).toEqual({ ...STACK, gap: ref('space.md') });
    expect(next.nodes['box']?.style.paddingTop).toEqual(ref('space.md'));
    for (const id of ['root', 'chip', 'card1', 'c_root']) {
      expect(next.nodes[id]).toBe(doc.nodes[id]);
    }
  });

  it('is undone by its inverse, also through applyOps', () => {
    const doc = deepFreeze(everywhereDocument());
    const op: Op = { t: 'renameToken', from: 'color.brand', to: 'color.accent' };
    const { doc: next, inverse } = applyOp(doc, op);
    expect(inverse).toEqual({ t: 'renameToken', from: 'color.accent', to: 'color.brand' });
    expect(applyOp(next, inverse).doc).toEqual(doc);
    const many = applyOps(doc, [op, { t: 'renameToken', from: 'space.4', to: 'space.md' }]);
    expect(applyOps(many.doc, many.inverses).doc).toEqual(doc);
  });

  it('renames a token nobody uses without copying the nodes', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next } = applyOp(doc, { t: 'renameToken', from: 'font.body', to: 'font.base' });
    expect(next.nodes).toBe(doc.nodes);
    expect(next.tokens['font.base']).toEqual({ type: 'string', value: 'Inter, sans-serif' });
  });

  it.each<[string, RenameTokenOp, OpErrorCode]>([
    ['a missing from', { t: 'renameToken', from: 'nope', to: 'x' }, 'TOKEN_NOT_FOUND'],
    [
      'a to that exists',
      { t: 'renameToken', from: 'color.primary', to: 'space.4' },
      'DUPLICATE_NAME',
    ],
    [
      'a to that breaks the rules',
      { t: 'renameToken', from: 'color.primary', to: 'Color' },
      'INVALID_TOKEN_NAME',
    ],
    [
      'a to of 65 characters',
      { t: 'renameToken', from: 'color.primary', to: 'a'.repeat(65) },
      'INVALID_TOKEN_NAME',
    ],
    [
      'a to that becomes another CSS variable',
      { t: 'renameToken', from: 'color.primary', to: 'space-4' },
      'TOKEN_NAME_COLLISION',
    ],
  ])('refuses %s with %s and changes nothing', (_why, op, code) => {
    const doc = deepFreeze(sampleDocument());
    expectCode(() => applyOp(doc, op), code);
    expect(doc).toStrictEqual(sampleDocument());
  });

  it('may become its own CSS variable spelled another way', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next } = applyOp(doc, { t: 'renameToken', from: 'space.4', to: 'space-4' });
    expect(next.nodes['hero']?.layout).toEqual({ ...STACK, gap: ref('space-4') });
  });

  it('changes nothing for the same name', () => {
    const doc = deepFreeze(sampleDocument());
    const result = applyOp(doc, { t: 'renameToken', from: 'space.4', to: 'space.4' });
    expect(result.doc).toBe(doc);
    expect(result.inverse).toEqual({ t: 'renameToken', from: 'space.4', to: 'space.4' });
  });
});

describe('describeTokenUsages', () => {
  it('names the page or component original of each use, pages first', () => {
    const usages = describeTokenUsages(everywhereDocument(), 'color.brand');
    const home = { kind: 'page', id: 'p1', name: 'Home' };
    const card = { kind: 'component', id: 'c1', name: 'Card' };
    expect(usages).toEqual([
      { nodeId: 'box', path: ['style', 'background'], owner: home },
      { nodeId: 'box', path: ['responsive', 'tablet', 'color'], owner: home },
      { nodeId: 'box', path: ['states', 'hover', 'borderColor'], owner: home },
      { nodeId: 'chip', path: ['props', 'tone'], owner: home },
      { nodeId: 'card1', path: ['props', 'bg'], owner: home },
      { nodeId: 'c_root', path: ['style', 'color'], owner: card },
      { nodeId: 'c_root', path: ['variantStyles', 'size', 'md', 'background'], owner: card },
    ]);
  });

  it('is empty for a token nobody uses and for a missing one', () => {
    expect(describeTokenUsages(sampleDocument(), 'font.body')).toEqual([]);
    expect(describeTokenUsages(sampleDocument(), 'nope')).toEqual([]);
  });

  it('skips a missing root and nodes no root reaches', () => {
    const doc = everywhereDocument();
    doc.pages['p2'] = { id: 'p2', name: 'Gone', route: '/gone', root: 'missing' };
    doc.nodes['lost'] = node('lost', { style: { color: ref('color.brand') } });
    expect(describeTokenUsages(doc, 'color.brand').map((u) => u.nodeId)).not.toContain('lost');
    expect(describeTokenUsages(doc, 'color.brand')).toHaveLength(7);
  });
});

describe('tokenUsageCounts', () => {
  it('counts every token in one pass, as many as describeTokenUsages lists', () => {
    const doc = everywhereDocument();
    const counts = tokenUsageCounts(doc);
    expect(counts.get('color.brand')).toBe(7);
    const names = new Set([...Object.keys(doc.tokens), ...counts.keys()]);
    for (const name of names) {
      expect(counts.get(name) ?? 0, name).toBe(describeTokenUsages(doc, name).length);
    }
  });

  it('counts the sample document: two uses each, none for an unused token', () => {
    const counts = tokenUsageCounts(sampleDocument());
    expect(Object.fromEntries(counts)).toEqual({ 'color.primary': 2, 'space.4': 2 });
    expect(counts.has('font.body')).toBe(false);
  });

  it('is empty for a document with no references, and counts a dangling reference', () => {
    const doc = sampleDocument();
    expect(tokenUsageCounts({ ...doc, tokens: {}, nodes: { root: node('root') } }).size).toBe(0);
    doc.nodes['cta']!.style.color = ref('color.gone');
    expect(tokenUsageCounts(doc).get('color.gone')).toBe(1);
  });

  it('skips a missing root and nodes no root reaches', () => {
    const doc = everywhereDocument();
    doc.pages['p2'] = { id: 'p2', name: 'Gone', route: '/gone', root: 'missing' };
    doc.nodes['lost'] = node('lost', { style: { color: ref('color.brand') } });
    expect(tokenUsageCounts(doc).get('color.brand')).toBe(7);
  });
});

describe('validateDocument token names', () => {
  it('accepts the sample document', () => {
    expect(validateDocument(sampleDocument())).toEqual([]);
  });

  it('reports a token name that breaks the rules', () => {
    const doc = sampleDocument();
    doc.tokens['Color.x'] = { type: 'color', value: '#000' };
    doc.tokens['b'.repeat(65)] = { type: 'color', value: '#000' };
    const result = parseDocument(doc);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues).toEqual([
      {
        code: 'INVALID_TOKEN_NAME',
        path: ['tokens', 'Color.x'],
        message: expect.stringContaining('Color.x'),
      },
      {
        code: 'INVALID_TOKEN_NAME',
        path: ['tokens', 'b'.repeat(65)],
        message: expect.stringContaining('at most 64'),
      },
    ]);
  });

  it('reports two tokens that become the same CSS variable, at the later name', () => {
    const doc = sampleDocument();
    doc.tokens['color-primary'] = { type: 'color', value: '#000' };
    const result = parseDocument(doc);
    expect(result.ok ? [] : result.issues).toEqual([
      {
        code: 'TOKEN_NAME_COLLISION',
        path: ['tokens', 'color.primary'],
        message: expect.stringContaining('--color-primary'),
      },
    ]);
  });
});
