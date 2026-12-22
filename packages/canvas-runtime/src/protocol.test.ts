import { createEmptyDocument, createSequentialIdGenerator } from '@linkly/ir';
import { createRegistry, type PropSpec } from '@linkly/registry';
import { uiKitPack } from '@linkly/ui-kit';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { buildPalette } from './palette';
import {
  CHANNEL,
  describeIssue,
  editorMessageSchema,
  message,
  paletteEntrySchema,
  PROTOCOL_VERSION,
  runtimeMessageSchema,
  TEXT_EDIT_MAX_LENGTH,
  textEditEndMessageSchema,
  textEditProp,
  type PalettePropSpec,
} from './protocol';

const doc = createEmptyDocument({ idGenerator: createSequentialIdGenerator() });
const rootId = Object.values(doc.pages)[0]!.root;
const ENVELOPE = { channel: CHANNEL, v: PROTOCOL_VERSION };
const RUNTIME_ENVELOPE = { ...ENVELOPE, nonce: 'n-1' };

const PALETTE_ENTRY = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  label: '버튼',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', default: '버튼' } },
};

/** One valid message of every type, and the field each one cannot do without. */
const EDITOR_CASES = [
  [{ type: 'load', doc, rootId, docVersion: 0, loadId: 1 }, 'doc'],
  [{ type: 'applyOps', ops: [{ t: 'remove', id: 'n1' }], docVersion: 1 }, 'ops'],
  [{ type: 'setRoot', rootId }, 'rootId'],
  [{ type: 'hitTest', requestId: 1, x: 10, y: 20 }, 'x'],
  [{ type: 'startTextEdit', id: 'n1' }, 'id'],
  [{ type: 'cancelTextEdit' }, 'type'],
  [{ type: 'forceState', id: 'n1', state: 'hover' }, 'state'],
  [{ type: 'previewVariant', choice: { size: 'lg' } }, 'choice'],
  [{ type: 'loadPacks', packs: [] }, 'packs'],
] as const;

const PACK_REF = { version: '1.0.0', adapter: '1.0.0', sha256: 'a'.repeat(64) };
const PACK_FILES = { id: 'alpha', ref: PACK_REF, code: 'export {}', data: { id: 'alpha' } };

const RUNTIME_CASES = [
  [{ type: 'ready', palette: [PALETTE_ENTRY] }, 'palette'],
  [
    {
      type: 'rects',
      loadId: 2,
      docVersion: 3,
      full: false,
      rects: { n1: { x: 0, y: 10, width: 100, height: 32 } },
      removed: ['n2'],
      contentHeight: 600,
    },
    'contentHeight',
  ],
  [{ type: 'hit', requestId: 1, nodeIds: ['inner', 'outer'] }, 'nodeIds'],
  [{ type: 'error', scope: 'op', code: 'NODE_NOT_FOUND', message: 'no n1' }, 'scope'],
  [{ type: 'needLoad' }, 'type'],
  [{ type: 'textEditEnd', id: 'n1', text: '새 글', committed: true }, 'committed'],
  [{ type: 'error', scope: 'pack', message: 'pack alpha: theme not built' }, 'message'],
  [
    {
      type: 'packsLoaded',
      loaded: ['alpha'],
      failed: [{ id: 'beta', code: 'HASH_MISMATCH', message: 'pack.js differs' }],
      palette: [PALETTE_ENTRY],
    },
    'failed',
  ],
] as const;

const without = (body: object, key: string) =>
  Object.fromEntries(Object.entries(body).filter(([k]) => k !== key));

describe('editor → runtime messages', () => {
  it.each(EDITOR_CASES)('accepts a valid %o', (body) => {
    expect(editorMessageSchema.safeParse({ ...ENVELOPE, ...body }).success).toBe(true);
    // runtime messages are a different union
    expect(runtimeMessageSchema.safeParse({ ...ENVELOPE, ...body }).success).toBe(false);
  });

  it.each(EDITOR_CASES)(
    'rejects %o with the wrong channel, version or a missing field',
    (body, key) => {
      expect(
        editorMessageSchema.safeParse({ ...ENVELOPE, ...body, channel: 'other' }).success,
      ).toBe(false);
      expect(editorMessageSchema.safeParse({ ...ENVELOPE, ...body, v: 2 }).success).toBe(false);
      expect(editorMessageSchema.safeParse(body).success).toBe(false);
      expect(editorMessageSchema.safeParse({ ...ENVELOPE, ...without(body, key) }).success).toBe(
        false,
      );
    },
  );

  it('rejects a document that breaks the IR schema and an empty op list', () => {
    const broken = { ...doc, schemaVersion: 2 };
    expect(
      editorMessageSchema.safeParse(
        message({ type: 'load', doc: broken, rootId, docVersion: 0, loadId: 1 } as never),
      ).success,
    ).toBe(false);
    expect(
      editorMessageSchema.safeParse(message({ type: 'applyOps', ops: [], docVersion: 1 })).success,
    ).toBe(false);
  });

  it('accepts a null root (no page) and rejects non-finite coordinates', () => {
    expect(editorMessageSchema.safeParse(message({ type: 'setRoot', rootId: null })).success).toBe(
      true,
    );
    expect(
      editorMessageSchema.safeParse(message({ type: 'hitTest', requestId: 0, x: Infinity, y: 0 }))
        .success,
    ).toBe(false);
    expect(
      editorMessageSchema.safeParse(message({ type: 'hitTest', requestId: 0, x: Number.NaN, y: 0 }))
        .success,
    ).toBe(false);
  });

  it('rejects null, a string and an unknown type', () => {
    for (const data of [null, 'load', { ...ENVELOPE, type: 'bogus' }]) {
      expect(editorMessageSchema.safeParse(data).success).toBe(false);
    }
  });

  it('takes loadPacks with packs and optional CSS, but not one id twice or a bad ref shape', () => {
    const parse = (packs: unknown[]) =>
      editorMessageSchema.safeParse({ ...ENVELOPE, type: 'loadPacks', packs }).success;
    expect(parse([PACK_FILES, { ...PACK_FILES, id: 'beta', css: '.b{}' }])).toBe(true);
    expect(parse([PACK_FILES, PACK_FILES])).toBe(false);
    expect(parse([{ ...PACK_FILES, ref: { version: '1.0.0' } }])).toBe(false);
    expect(parse([{ ...PACK_FILES, id: '' }])).toBe(false);
    expect(parse([{ ...PACK_FILES, extra: 1 }])).toBe(false);
  });
});

describe('runtime → editor messages', () => {
  it.each(RUNTIME_CASES)('accepts a valid %o', (body) => {
    expect(runtimeMessageSchema.safeParse({ ...RUNTIME_ENVELOPE, ...body }).success).toBe(true);
  });

  it.each(RUNTIME_CASES)(
    'rejects %o with the wrong channel, version or a missing field',
    (body, key) => {
      expect(
        runtimeMessageSchema.safeParse({ ...RUNTIME_ENVELOPE, ...body, channel: 'x' }).success,
      ).toBe(false);
      expect(runtimeMessageSchema.safeParse({ ...RUNTIME_ENVELOPE, ...body, v: 0 }).success).toBe(
        false,
      );
      expect(runtimeMessageSchema.safeParse({ ...ENVELOPE, ...without(body, key) }).success).toBe(
        false,
      );
    },
  );

  it('rejects a negative rect size, an unknown error scope and extra fields', () => {
    const rects = {
      type: 'rects',
      loadId: 0,
      docVersion: 0,
      full: true,
      removed: [],
      contentHeight: 0,
      nonce: 'n',
    };
    expect(
      runtimeMessageSchema.safeParse(
        message({ ...rects, rects: { n1: { x: 0, y: 0, width: -1, height: 1 } } } as never),
      ).success,
    ).toBe(false);
    expect(
      runtimeMessageSchema.safeParse(
        message({ type: 'error', scope: 'x', message: '', nonce: 'n' } as never),
      ).success,
    ).toBe(false);
    expect(
      runtimeMessageSchema.safeParse(message({ type: 'needLoad', extra: 1, nonce: 'n' } as never))
        .success,
    ).toBe(false);
  });

  it('rejects packsLoaded with an unknown failure code', () => {
    expect(
      runtimeMessageSchema.safeParse({
        ...RUNTIME_ENVELOPE,
        type: 'packsLoaded',
        loaded: [],
        failed: [{ id: 'beta', code: 'NETWORK', message: '' }],
        palette: [],
      }).success,
    ).toBe(false);
  });

  it.each(RUNTIME_CASES)('rejects %o without a nonce, or with an empty one', (body) => {
    expect(runtimeMessageSchema.safeParse({ ...ENVELOPE, ...body }).success).toBe(false);
    expect(runtimeMessageSchema.safeParse({ ...ENVELOPE, ...body, nonce: '' }).success).toBe(false);
  });

  it('rejects rects without a loadId', () => {
    const [body] = RUNTIME_CASES[1];
    expect(runtimeMessageSchema.safeParse({ ...RUNTIME_ENVELOPE, ...body }).success).toBe(true);
    expect(
      runtimeMessageSchema.safeParse({ ...RUNTIME_ENVELOPE, ...without(body, 'loadId') }).success,
    ).toBe(false);
  });

  it('accepts an empty rect report (a page with no nodes drawn)', () => {
    const report = {
      ...RUNTIME_ENVELOPE,
      type: 'rects',
      loadId: 0,
      docVersion: 0,
      full: true,
      rects: {},
      removed: [],
      contentHeight: 0,
    };
    expect(runtimeMessageSchema.parse(report)).toEqual(report);
  });
});

describe('palette entries', () => {
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  const palette = buildPalette(registry);

  const functionsIn = (value: unknown, path = '$'): string[] => {
    if (typeof value === 'function') return [path];
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, inner]) => functionsIn(inner, `${path}.${key}`));
  };

  it('holds every ui-kit component, with no function anywhere, and survives JSON', () => {
    expect(palette.map((entry) => entry.name).sort()).toEqual(
      uiKitPack.components.map((c) => c.manifest.name).sort(),
    );
    expect(functionsIn(palette)).toEqual([]);
    expect(JSON.parse(JSON.stringify(palette))).toEqual(palette);
    for (const entry of palette) expect(paletteEntrySchema.parse(entry)).toEqual(entry);
    expect(palette.find((entry) => entry.name === 'Button')).toMatchObject({
      pack: '@linkly/ui-kit',
      label: '버튼',
      category: '기본',
    });
  });

  it('leaves out component, style target and import path', () => {
    for (const entry of palette) {
      expect(Object.keys(entry)).not.toContain('component');
      expect(Object.keys(entry)).not.toContain('importPath');
      expect(Object.keys(entry)).not.toContain('style');
    }
  });

  it('rejects an entry carrying a function or an unknown prop type', () => {
    expect(paletteEntrySchema.safeParse({ ...PALETTE_ENTRY, component: () => null }).success).toBe(
      false,
    );
    expect(
      paletteEntrySchema.safeParse({ ...PALETTE_ENTRY, props: { x: { type: 'color' } } }).success,
    ).toBe(false);
  });

  it('is an empty list when no pack is registered', () => {
    expect(buildPalette(createRegistry())).toEqual([]);
  });

  it('carries a data prop’s fieldsFrom (Table rows → columns) and refuses a non-string one', () => {
    const table = palette.find((entry) => entry.name === 'Table');
    expect(table?.props['rows']).toEqual({
      type: 'data',
      label: '행',
      shape: 'array',
      fieldsFrom: 'columns',
    });
    const rows = { type: 'data', shape: 'array', fieldsFrom: 1 };
    expect(paletteEntrySchema.safeParse({ ...PALETTE_ENTRY, props: { rows } }).success).toBe(false);
  });

  it("keeps PalettePropSpec in step with the registry's PropSpec", () => {
    expectTypeOf<PropSpec>().toEqualTypeOf<PalettePropSpec>();
    expect(palette.length).toBeGreaterThan(0);
  });
});

describe('describeIssue', () => {
  it('names the path and the problem of the first issue', () => {
    const result = editorMessageSchema.safeParse(
      message({ type: 'hitTest', requestId: 0, x: 'a', y: 0 } as never),
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(describeIssue(result.error)).toMatch(/^x: /);
  });

  it('says (root) for a message that is not an object', () => {
    const result = editorMessageSchema.safeParse(42);
    expect(result.success).toBe(false);
    if (!result.success) expect(describeIssue(result.error)).toMatch(/^\(root\): /);
  });
});

describe('forceState messages', () => {
  const force = (id: unknown, state: unknown) =>
    editorMessageSchema.safeParse({ ...ENVELOPE, type: 'forceState', id, state }).success;

  it('accepts every interaction state', () => {
    for (const state of ['hover', 'active', 'focus', 'disabled']) {
      expect(force('n1', state)).toBe(true);
    }
  });

  it('accepts null for both fields (no forced state)', () => {
    expect(force(null, null)).toBe(true);
  });

  it('rejects an unknown state, an empty id, a missing field and extra fields', () => {
    expect(force('n1', 'pressed')).toBe(false);
    expect(force('n1', 'HOVER')).toBe(false);
    expect(force('', 'hover')).toBe(false);
    expect(
      editorMessageSchema.safeParse({ ...ENVELOPE, type: 'forceState', id: 'n1' }).success,
    ).toBe(false);
    expect(
      editorMessageSchema.safeParse({
        ...ENVELOPE,
        type: 'forceState',
        id: 'n1',
        state: 'hover',
        bp: 'tablet',
      }).success,
    ).toBe(false);
  });
});

describe('previewVariant messages', () => {
  const preview = (choice: unknown, extra: Record<string, unknown> = {}) =>
    editorMessageSchema.safeParse({ ...ENVELOPE, type: 'previewVariant', choice, ...extra })
      .success;

  it('accepts options by axis, and an empty choice', () => {
    expect(preview({ size: 'lg', tone: 'dark' })).toBe(true);
    expect(preview({})).toBe(true);
  });

  it('accepts null (the base style)', () => {
    expect(preview(null)).toBe(true);
  });

  it('rejects a missing choice, a non-string option, empty names and unknown fields', () => {
    expect(editorMessageSchema.safeParse({ ...ENVELOPE, type: 'previewVariant' }).success).toBe(
      false,
    );
    expect(preview({ size: 2 })).toBe(false);
    expect(preview({ size: '' })).toBe(false);
    expect(preview({ '': 'lg' })).toBe(false);
    expect(preview(['lg'])).toBe(false);
    expect(preview({ size: 'lg' }, { componentId: 'tag' })).toBe(false);
  });
});

describe('text edit messages', () => {
  const end = (text: string) => ({
    ...RUNTIME_ENVELOPE,
    type: 'textEditEnd',
    id: 'n1',
    text,
    committed: true,
  });

  it('accepts text up to 10000 characters, including empty text', () => {
    expect(TEXT_EDIT_MAX_LENGTH).toBe(10000);
    expect(textEditEndMessageSchema.safeParse(end('a'.repeat(10000))).success).toBe(true);
    expect(textEditEndMessageSchema.safeParse(end('')).success).toBe(true);
  });

  it('rejects 10001 characters, a non-boolean committed, an empty id and extra fields', () => {
    expect(textEditEndMessageSchema.safeParse(end('a'.repeat(10001))).success).toBe(false);
    expect(textEditEndMessageSchema.safeParse({ ...end('x'), committed: 'yes' }).success).toBe(
      false,
    );
    expect(textEditEndMessageSchema.safeParse({ ...end('x'), id: '' }).success).toBe(false);
    expect(
      editorMessageSchema.safeParse({ ...ENVELOPE, type: 'startTextEdit', id: 'n1', text: 'x' })
        .success,
    ).toBe(false);
    expect(
      editorMessageSchema.safeParse({ ...ENVELOPE, type: 'startTextEdit', id: '' }).success,
    ).toBe(false);
  });

  it('picks the text prop, else label, else a text children, else none for in-place editing', () => {
    expect(textEditProp({ children: { type: 'text' } })).toBe('children');
    expect(textEditProp({ children: { type: 'text' }, label: { type: 'text' } })).toBe('label');
    expect(textEditProp({ children: { type: 'slot' } })).toBeNull();
    expect(textEditProp({ text: { type: 'text' }, label: { type: 'text' } })).toBe('text');
    expect(textEditProp({ label: { type: 'text' }, text: { type: 'boolean' } })).toBe('label');
    expect(textEditProp({ label: { type: 'enum', options: [] } })).toBeNull();
    expect(textEditProp({})).toBeNull();
  });
});
