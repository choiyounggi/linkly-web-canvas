import { describe, expect, it } from 'vitest';
import { layoutAt, renameNodeTokenRefs, tokenUsages } from './document';
import { OpError } from './errors';
import { createSequentialIdGenerator } from './id';
import { applyOp, applyOps } from './ops';
import { planDetachInstance, planExtractComponent } from './plans';
import { nodeSchema, opSchema } from './schema';
import { deepFreeze, node, sampleDocument, STACK } from './test-helpers';
import { describeTokenUsages, tokenUsageCounts } from './tokens';
import type { CanvasDocument, Layout, Op } from './types';
import { parseDocument, validateDocument } from './validate';

const COLUMN: Layout = { ...STACK, direction: 'column' };
const ROW: Layout = { ...STACK, direction: 'row' };
const GRID: Layout = { mode: 'grid', columns: '1fr 1fr', rowGap: 8, columnGap: 8 };

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error.code;
    throw error;
  }
  return undefined;
};

/** sampleDocument whose hero is a row with a mobile column layout. */
function withMobileColumn(): CanvasDocument {
  const doc = sampleDocument();
  const hero = doc.nodes['hero']!;
  doc.nodes['hero'] = { ...hero, layout: { ...ROW }, responsiveLayout: { mobile: COLUMN } };
  return doc;
}

describe('responsiveLayout schema', () => {
  it('accepts a node with a mobile layout', () => {
    const parsed = nodeSchema.safeParse(node('a', { responsiveLayout: { mobile: COLUMN } }));
    expect(parsed.success).toBe(true);
  });

  it('rejects an unknown breakpoint key and a partial layout', () => {
    expect(
      nodeSchema.safeParse(node('a', { responsiveLayout: { desktop: COLUMN } as never })).success,
    ).toBe(false);
    expect(
      nodeSchema.safeParse(node('a', { responsiveLayout: { mobile: { mode: 'stack' } as never } }))
        .success,
    ).toBe(false);
  });

  it('refuses setLayout without bp and with layout null, accepts it with bp', () => {
    expect(opSchema.safeParse({ t: 'setLayout', id: 'a', layout: null }).success).toBe(false);
    expect(
      opSchema.safeParse({ t: 'setLayout', id: 'a', bp: 'mobile', layout: null }).success,
    ).toBe(true);
    expect(
      opSchema.safeParse({ t: 'setLayout', id: 'a', bp: 'desktop', layout: ROW }).success,
    ).toBe(false);
  });

  it.each([
    ['a mode none layer', node('a', { responsiveLayout: { mobile: { mode: 'none' } } })],
    [
      'a node whose base layout is none',
      node('a', { kind: 'text', layout: { mode: 'none' }, responsiveLayout: { mobile: COLUMN } }),
    ],
    [
      'an instance',
      node('a', {
        kind: 'instance',
        component: { source: 'pack', pack: 'ui-kit', name: 'Button' },
        layout: { mode: 'free' },
        responsiveLayout: { tablet: COLUMN },
      }),
    ],
  ])('validateDocument reports INVALID_RESPONSIVE_LAYOUT for %s', (_label, bad) => {
    const doc = sampleDocument();
    doc.nodes['a'] = bad;
    doc.nodes['root'] = { ...doc.nodes['root']!, children: [...doc.nodes['root']!.children, 'a'] };
    const issues = validateDocument(doc);
    expect(issues.map((issue) => issue.code)).toEqual(['INVALID_RESPONSIVE_LAYOUT']);
    expect(issues[0]?.path).toEqual(['nodes', 'a', 'responsiveLayout']);
  });

  it('parseDocument drops an empty responsiveLayout', () => {
    const doc = sampleDocument();
    doc.nodes['hero'] = { ...doc.nodes['hero']!, responsiveLayout: {} };
    const result = parseDocument(doc);
    expect(result.ok).toBe(true);
    expect(result.ok && 'responsiveLayout' in result.doc.nodes['hero']!).toBe(false);
  });
});

describe('layoutAt', () => {
  it('falls back mobile → tablet → base', () => {
    const base = node('a', { layout: ROW });
    expect(layoutAt(base, 'mobile')).toBe(base.layout);
    const tabletOnly = node('a', { layout: ROW, responsiveLayout: { tablet: GRID } });
    expect(layoutAt(tabletOnly, 'mobile')).toBe(GRID);
    expect(layoutAt(tabletOnly, 'tablet')).toBe(GRID);
    expect(layoutAt(tabletOnly, 'desktop')).toBe(tabletOnly.layout);
    const both = node('a', { layout: ROW, responsiveLayout: { tablet: GRID, mobile: COLUMN } });
    expect(layoutAt(both, 'mobile')).toBe(COLUMN);
  });
});

describe('setLayout with bp', () => {
  it('writes a breakpoint layer and the inverse removes it', () => {
    const start = deepFreeze(sampleDocument());
    const { doc, inverse } = applyOp(start, {
      t: 'setLayout',
      id: 'hero',
      bp: 'mobile',
      layout: COLUMN,
    });
    expect(doc.nodes['hero']?.responsiveLayout).toEqual({ mobile: COLUMN });
    expect(doc.nodes['hero']?.layout).toBe(start.nodes['hero']?.layout);
    expect(inverse).toEqual({ t: 'setLayout', id: 'hero', bp: 'mobile', layout: null });
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it('replacing a layer returns the old one in the inverse (round trip)', () => {
    const start = deepFreeze(withMobileColumn());
    const { doc, inverse } = applyOp(start, {
      t: 'setLayout',
      id: 'hero',
      bp: 'mobile',
      layout: GRID,
    });
    expect(doc.nodes['hero']?.responsiveLayout?.mobile).toEqual(GRID);
    expect(inverse).toEqual({ t: 'setLayout', id: 'hero', bp: 'mobile', layout: COLUMN });
    expect(applyOp(doc, inverse).doc).toStrictEqual(start);
  });

  it('removing one of two layers keeps the other; removing the last drops the field', () => {
    let doc = withMobileColumn();
    doc = applyOp(doc, { t: 'setLayout', id: 'hero', bp: 'tablet', layout: GRID }).doc;
    doc = applyOp(doc, { t: 'setLayout', id: 'hero', bp: 'mobile', layout: null }).doc;
    expect(doc.nodes['hero']?.responsiveLayout).toEqual({ tablet: GRID });
    doc = applyOp(doc, { t: 'setLayout', id: 'hero', bp: 'tablet', layout: null }).doc;
    expect('responsiveLayout' in doc.nodes['hero']!).toBe(false);
  });

  it('removing a layer that is not there changes nothing', () => {
    const start = sampleDocument();
    const result = applyOp(start, { t: 'setLayout', id: 'hero', bp: 'tablet', layout: null });
    expect(result.doc).toBe(start);
    expect(result.inverse).toEqual({ t: 'setLayout', id: 'hero', bp: 'tablet', layout: null });
  });

  it('keeps a layer equal to the base layout (the editor cleans those up)', () => {
    const start = sampleDocument();
    const base = start.nodes['hero']!.layout;
    const { doc } = applyOp(start, { t: 'setLayout', id: 'hero', bp: 'mobile', layout: base });
    expect(doc.nodes['hero']?.responsiveLayout).toEqual({ mobile: base });
  });

  it('refuses a missing token in a breakpoint layer with TOKEN_NOT_FOUND', () => {
    const op: Op = {
      t: 'setLayout',
      id: 'hero',
      bp: 'mobile',
      layout: { ...STACK, gap: { token: 'space.99' } },
    };
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('TOKEN_NOT_FOUND');
  });

  it.each<[string, Op]>([
    ['a none layer', { t: 'setLayout', id: 'hero', bp: 'mobile', layout: { mode: 'none' } }],
    [
      'a layer on a node whose base is none',
      { t: 'setLayout', id: 'title', bp: 'mobile', layout: ROW },
    ],
    ['a layer on an instance', { t: 'setLayout', id: 'cta', bp: 'tablet', layout: ROW }],
  ])('refuses %s with INVALID_RESPONSIVE_LAYOUT', (_label, op) => {
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('INVALID_RESPONSIVE_LAYOUT');
  });

  it('refuses setting the base to none while breakpoint layers exist', () => {
    const doc = withMobileColumn();
    const op: Op = { t: 'setLayout', id: 'hero', layout: { mode: 'none' } };
    expect(codeOf(() => applyOp(doc, op))).toBe('INVALID_RESPONSIVE_LAYOUT');
    // Without layers it is allowed.
    expect(applyOp(sampleDocument(), op).doc.nodes['hero']?.layout).toEqual({ mode: 'none' });
  });

  it('refuses setLayout without bp and layout null as INVALID_OP', () => {
    const op = { t: 'setLayout', id: 'hero', layout: null } as Op;
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('INVALID_OP');
  });

  it('refuses an insert whose node breaks the rules', () => {
    const op: Op = {
      t: 'insert',
      parent: 'root',
      index: 0,
      nodes: [node('bad', { responsiveLayout: { mobile: { mode: 'none' } } })],
    };
    expect(codeOf(() => applyOp(sampleDocument(), op))).toBe('INVALID_RESPONSIVE_LAYOUT');
  });
});

describe('tokens in breakpoint layouts', () => {
  const withTokenGap = (): CanvasDocument =>
    applyOp(sampleDocument(), {
      t: 'setLayout',
      id: 'root',
      bp: 'mobile',
      layout: { ...STACK, gap: { token: 'space.4' } },
    }).doc;

  it('lists and counts the reference as responsiveLayout.mobile.gap', () => {
    const doc = withTokenGap();
    expect(tokenUsages(doc, 'space.4')).toContainEqual({
      nodeId: 'root',
      path: ['responsiveLayout', 'mobile', 'gap'],
    });
    expect(describeTokenUsages(doc, 'space.4').map((u) => u.path.join('.'))).toContain(
      'responsiveLayout.mobile.gap',
    );
    expect(tokenUsageCounts(doc).get('space.4')).toBe(
      (tokenUsageCounts(sampleDocument()).get('space.4') ?? 0) + 1,
    );
  });

  it('renameToken rewrites the reference and refuses deleting the token', () => {
    const doc = withTokenGap();
    const renamed = applyOp(doc, { t: 'renameToken', from: 'space.4', to: 'space.md' }).doc;
    expect(renamed.nodes['root']?.responsiveLayout?.mobile).toEqual({
      ...STACK,
      gap: { token: 'space.md' },
    });
    const stripped = applyOps(doc, [
      { t: 'setLayout', id: 'hero', layout: { ...STACK } },
      { t: 'setStyle', id: 'hero', patch: { paddingTop: null } },
    ]).doc;
    expect(codeOf(() => applyOp(stripped, { t: 'setToken', name: 'space.4', value: null }))).toBe(
      'TOKEN_IN_USE',
    );
  });

  it('renameNodeTokenRefs returns the same node when no layer references the token', () => {
    const plain = node('a', { responsiveLayout: { mobile: COLUMN } });
    expect(renameNodeTokenRefs(plain, 'space.4', 'space.md')).toBe(plain);
  });
});

describe('detach keeps the original root breakpoint layout', () => {
  it('copies the component root responsiveLayout to the detached copy', () => {
    const ids = createSequentialIdGenerator();
    const start = withMobileColumn();
    const extracted = applyOps(
      start,
      planExtractComponent(start, { ids: ['hero'], name: 'Hero', expose: [], newId: ids }),
    ).doc;
    const instanceId = extracted.nodes['root']!.children[0]!;
    expect(extracted.nodes[instanceId]?.kind).toBe('instance');
    expect('responsiveLayout' in extracted.nodes[instanceId]!).toBe(false);
    const detached = applyOps(
      extracted,
      planDetachInstance(extracted, { id: instanceId, newId: ids }),
    ).doc;
    const copy = detached.nodes[detached.nodes['root']!.children[0]!]!;
    expect(copy.kind).toBe('frame');
    expect(copy.responsiveLayout).toEqual({ mobile: COLUMN });
    expect(validateDocument(detached)).toEqual([]);
  });
});
