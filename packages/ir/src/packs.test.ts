import { describe, expect, it } from 'vitest';
import { applyOp, applyOps } from './ops';
import { isExactVersion, PACK_ID_MAX } from './packs';
import { deepFreeze, node, sampleDocument } from './test-helpers';
import type { CanvasDocument, PackRef } from './types';
import { parseDocument, validateDocument } from './validate';

const SHA = 'a'.repeat(64);
const REF: PackRef = { version: '5.0.0', adapter: '0.1.0', sha256: SHA };
const REF_2: PackRef = { version: '5.1.0', adapter: '0.1.0', sha256: 'b'.repeat(64) };

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe('isExactVersion', () => {
  it.each([
    '1.2.3',
    '0.0.0',
    '1.0.0-beta.1',
    '10.20.30-rc-1',
    '1.0.0-0',
    '1.0.0-alpha.0',
    '1.0.0-0a',
    '1.0.0-x-y.00a',
  ])('accepts %s', (version) => {
    expect(isExactVersion(version)).toBe(true);
  });

  it.each(['^1.2.3', '~1', '~1.2.3', '1.x', '*', 'latest', '1.2', '', '1.2.3+build', ' 1.2.3'])(
    'refuses %j',
    (version) => {
      expect(isExactVersion(version)).toBe(false);
    },
  );

  // semver 2.0: npm refuses a leading zero in a number or a numeric prerelease part.
  it.each(['01.2.3', '1.02.3', '1.2.03', '1.0.0-01', '1.0.0-alpha.01', '00.0.0'])(
    'refuses the leading zero in %s',
    (version) => {
      expect(isExactVersion(version)).toBe(false);
    },
  );
});

describe('setPack', () => {
  it('pins a pack, and its inverse removes the field again', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next, inverse } = applyOp(doc, { t: 'setPack', id: 'mui', ref: REF });
    expect(next.packs).toEqual({ mui: REF });
    expect(inverse).toEqual({ t: 'setPack', id: 'mui', ref: null });
    const back = applyOp(next, inverse).doc;
    expect(back).toStrictEqual(doc);
    expect(Object.hasOwn(back, 'packs')).toBe(false);
  });

  it('re-pins a pack, and its inverse gives back the previous ref', () => {
    const doc = { ...sampleDocument(), packs: { mui: REF } };
    const { doc: next, inverse } = applyOp(doc, { t: 'setPack', id: 'mui', ref: REF_2 });
    expect(next.packs).toEqual({ mui: REF_2 });
    expect(inverse).toEqual({ t: 'setPack', id: 'mui', ref: REF });
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('unpins one pack and keeps the others', () => {
    const doc = { ...sampleDocument(), packs: { mui: REF, shadcn: REF_2 } };
    const { doc: next, inverse } = applyOp(doc, { t: 'setPack', id: 'mui', ref: null });
    expect(next.packs).toEqual({ shadcn: REF_2 });
    expect(inverse).toEqual({ t: 'setPack', id: 'mui', ref: REF });
  });

  it('removes the packs field when the last pack is unpinned', () => {
    const doc = { ...sampleDocument(), packs: { mui: REF } };
    const { doc: next, inverse } = applyOp(doc, { t: 'setPack', id: 'mui', ref: null });
    expect(Object.hasOwn(next, 'packs')).toBe(false);
    expect(applyOp(next, inverse).doc).toStrictEqual(doc);
  });

  it('round-trips a sequence of pins through applyOps and the inverses', () => {
    const doc = deepFreeze(sampleDocument());
    const { doc: next, inverses } = applyOps(doc, [
      { t: 'setPack', id: 'mui', ref: REF },
      { t: 'setPack', id: 'shadcn', ref: { ...REF_2, cssSha256: 'c'.repeat(64) } },
      { t: 'setPack', id: 'mui', ref: REF_2 },
      { t: 'setPack', id: 'shadcn', ref: null },
    ]);
    expect(next.packs).toEqual({ mui: REF_2 });
    expect(applyOps(next, inverses).doc).toStrictEqual(doc);
  });

  it('returns the same document for a ref equal to the pinned one or an unpinned null', () => {
    const doc = { ...sampleDocument(), packs: { mui: REF } };
    expect(applyOp(doc, { t: 'setPack', id: 'mui', ref: { ...REF } }).doc).toBe(doc);
    const plain = sampleDocument();
    const result = applyOp(plain, { t: 'setPack', id: 'mui', ref: null });
    expect(result.doc).toBe(plain);
    expect(result.inverse).toEqual({ t: 'setPack', id: 'mui', ref: null });
  });

  it.each<[string, string, PackRef]>([
    ['a 63-character sha256', 'mui', { ...REF, sha256: 'a'.repeat(63) }],
    ['an uppercase sha256', 'mui', { ...REF, sha256: 'A'.repeat(64) }],
    ['an uppercase cssSha256', 'mui', { ...REF, cssSha256: 'F'.repeat(64) }],
    ['a version range', 'mui', { ...REF, version: '^5.0.0' }],
    ['an adapter tag', 'mui', { ...REF, adapter: 'latest' }],
    ['the built-in pack id', '@linkly/ui-kit', REF],
    ['an id with a space', 'my pack', REF],
    ['an empty id', '', REF],
    ['an id over the limit', 'p'.repeat(PACK_ID_MAX + 1), REF],
    ['a reserved id', '__proto__', REF],
  ])('refuses %s with INVALID_PACK_REF', (_, id, ref) => {
    const doc = deepFreeze(sampleDocument());
    expect(codeOf(() => applyOp(doc, { t: 'setPack', id, ref }))).toBe('INVALID_PACK_REF');
  });

  it('accepts an id of exactly the limit', () => {
    const id = 'p'.repeat(PACK_ID_MAX);
    expect(applyOp(sampleDocument(), { t: 'setPack', id, ref: REF }).doc.packs).toEqual({
      [id]: REF,
    });
  });

  it('refuses to unpin a pack an instance uses with PACK_IN_USE, naming the instance', () => {
    const base = sampleDocument();
    const doc: CanvasDocument = deepFreeze({
      ...base,
      nodes: {
        ...base.nodes,
        cta: { ...base.nodes['cta']!, component: { source: 'pack', pack: 'mui', name: 'Button' } },
      },
      packs: { mui: REF },
    });
    expect(() => applyOp(doc, { t: 'setPack', id: 'mui', ref: null })).toThrow(/PACK_IN_USE.*cta/);
    // Re-pinning a pack in use is fine: only unpinning would orphan the instance.
    expect(applyOp(doc, { t: 'setPack', id: 'mui', ref: REF_2 }).doc.packs).toEqual({
      mui: REF_2,
    });
  });

  it('refuses a ref with an extra field as INVALID_OP', () => {
    const ref = { ...REF, extra: 1 } as unknown as PackRef;
    expect(codeOf(() => applyOp(sampleDocument(), { t: 'setPack', id: 'mui', ref }))).toBe(
      'INVALID_OP',
    );
  });
});

describe('validateDocument packs', () => {
  it('accepts valid pins and an empty packs record', () => {
    expect(validateDocument({ ...sampleDocument(), packs: { mui: REF } })).toEqual([]);
    expect(validateDocument({ ...sampleDocument(), packs: {} })).toEqual([]);
  });

  it('reports each bad id and field with INVALID_PACK_REF', () => {
    const doc: CanvasDocument = {
      ...sampleDocument(),
      packs: {
        '@linkly/ui-kit': REF,
        mui: { version: '5.x', adapter: '0.1.0', sha256: SHA, cssSha256: 'ABC' },
      },
    };
    expect(validateDocument(doc).map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'INVALID_PACK_REF', path: ['packs', '@linkly/ui-kit'] },
      { code: 'INVALID_PACK_REF', path: ['packs', 'mui', 'version'] },
      { code: 'INVALID_PACK_REF', path: ['packs', 'mui', 'cssSha256'] },
    ]);
  });

  it('parseDocument keeps packs and refuses a ref missing its sha256', () => {
    const doc = { ...sampleDocument(), packs: { mui: REF } };
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual({ ok: true, doc });
    const broken = { ...sampleDocument(), packs: { mui: { version: '1.0.0', adapter: '1.0.0' } } };
    const result = parseDocument(broken);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toEqual(['SCHEMA']);
  });

  it('a pack instance does not need a pin (packs like ui-kit are built in)', () => {
    const doc: CanvasDocument = {
      ...sampleDocument(),
      nodes: {
        ...sampleDocument().nodes,
        extra: node('extra', {
          kind: 'instance',
          component: { source: 'pack', pack: 'other', name: 'X' },
          layout: { mode: 'none' },
        }),
      },
    };
    doc.nodes['root'] = {
      ...doc.nodes['root']!,
      children: [...doc.nodes['root']!.children, 'extra'],
    };
    expect(validateDocument(doc)).toEqual([]);
  });
});
