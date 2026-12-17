// @vitest-environment jsdom
import type { PackRef } from '@linkly/ir';
import { createRegistry, SHARED_GLOBAL, SHARED_MODULES, type Registry } from '@linkly/registry';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPackLoader,
  importBlobModule,
  PACK_CODE_MAX_BYTES,
  PACK_CSS_MAX_BYTES,
  sha256Hex,
  sizeProblem,
} from './packLoader';
import type { PackFiles } from './protocol';
import { fillSharedModules, RUNTIME_SHARED_MODULES } from './shared';

const encoder = new TextEncoder();
const hash = (text: string) => sha256Hex(encoder.encode(text));

const manifest = (name: string, importPath: string) => ({
  name,
  category: '테스트',
  importPath,
  props: {},
  style: { target: 'wrapper' as const },
  defaultSize: { width: 'hug' as const, height: 'hug' as const },
  canHaveChildren: false,
});

const alphaData = (version = '1.0.0') => ({
  id: 'alpha',
  version,
  components: [{ component: null, manifest: manifest('AlphaCard', 'alpha-lib') }],
  providers: [{ importPath: 'alpha-lib', exportName: 'AlphaProvider', themeProp: 'theme' }],
  dependencies: { 'alpha-lib': version },
  theme: {
    factory: { importPath: 'alpha-lib', exportName: 'createAlphaTheme' },
    map: { primary: { token: 'color.primary', type: 'color' as const } },
  },
});

const betaData = () => ({
  id: 'beta',
  version: '2.0.0',
  components: [
    { component: null, manifest: manifest('BetaBadge', 'beta-lib') },
    { component: null, manifest: { ...manifest('BetaBox', 'beta-lib'), exportName: 'Box' } },
  ],
  dependencies: { 'beta-lib': '2.0.0' },
});

const AlphaCard = () => null;
const AlphaProvider = () => null;
const createAlphaTheme = (theme: object) => ({ made: theme });
const BetaBadge = () => null;
const Box = () => null;

/** The module each code string "imports" as. */
const MODULES: Record<string, unknown> = {
  'alpha v1': {
    linklyExports: {
      'alpha-lib#AlphaCard': AlphaCard,
      'alpha-lib#AlphaProvider': AlphaProvider,
      'alpha-lib#createAlphaTheme': createAlphaTheme,
    },
  },
  'alpha v2': {
    linklyExports: {
      'alpha-lib#AlphaCard': AlphaCard,
      'alpha-lib#AlphaProvider': AlphaProvider,
      'alpha-lib#createAlphaTheme': createAlphaTheme,
    },
  },
  'beta v1': { linklyExports: { 'beta-lib#BetaBadge': BetaBadge, 'beta-lib#Box': Box } },
  'beta no box': { linklyExports: { 'beta-lib#BetaBadge': BetaBadge } },
  'alpha bad factory': {
    linklyExports: {
      'alpha-lib#AlphaCard': AlphaCard,
      'alpha-lib#AlphaProvider': AlphaProvider,
      'alpha-lib#createAlphaTheme': 'not a function',
    },
  },
  'no table': { default: {} },
};

const BETA_CSS = '.beta-badge { color: rgb(1, 2, 3); }';

async function files(
  id: string,
  code: string,
  data: unknown,
  options: { css?: string; ref?: Partial<PackRef> } = {},
): Promise<PackFiles> {
  const version =
    typeof data === 'object' && data !== null && 'version' in data ? String(data.version) : '1.0.0';
  const ref: PackRef = {
    version,
    adapter: '1.0.0',
    sha256: await hash(code),
    ...(options.css !== undefined && { cssSha256: await hash(options.css) }),
    ...options.ref,
  };
  return { id, ref, code, data, ...(options.css !== undefined && { css: options.css }) };
}

let registry: Registry;
let importCode: ReturnType<typeof vi.fn<(code: string) => Promise<unknown>>>;
let shareModules: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  registry = createRegistry();
  importCode = vi.fn(async (code: string) => {
    if (!Object.hasOwn(MODULES, code)) throw new SyntaxError(`Unexpected token in ${code}`);
    return MODULES[code];
  });
  shareModules = vi.fn();
});

afterEach(() => {
  document.head.replaceChildren();
});

const makeLoader = () => createPackLoader({ registry, document, importCode, shareModules });

const styleOf = (id: string) => document.head.querySelector(`style[data-lc-pack="${id}"]`);

describe('createPackLoader', () => {
  it('registers two packs whose files match their hashes, in list order, with the CSS', async () => {
    const loader = makeLoader();
    const result = await loader.load([
      await files('alpha', 'alpha v1', alphaData()),
      await files('beta', 'beta v1', betaData(), { css: BETA_CSS }),
    ]);
    expect(result).toEqual({ loaded: ['alpha', 'beta'], failed: [] });
    expect(registry.packs().map((pack) => pack.id)).toEqual(['alpha', 'beta']);
    expect(registry.get({ pack: 'alpha', name: 'AlphaCard' })?.component).toBe(AlphaCard);
    // exportName wins over the name.
    expect(registry.get({ pack: 'beta', name: 'BetaBox' })?.component).toBe(Box);
    expect(styleOf('beta')?.textContent).toBe(BETA_CSS);
    expect(styleOf('alpha')).toBeNull();
    const [alpha] = loader.loaded();
    expect(alpha?.providers.map(({ component }) => component)).toEqual([AlphaProvider]);
    expect(alpha?.factory).toBe(createAlphaTheme);
    expect(shareModules).toHaveBeenCalled();
  });

  it('refuses code whose hash differs without importing it', async () => {
    const loader = makeLoader();
    const alpha = await files('alpha', 'alpha v1', alphaData());
    const result = await loader.load([{ ...alpha, code: 'alpha v2' }]);
    expect(result.loaded).toEqual([]);
    expect(result.failed).toEqual([
      { id: 'alpha', code: 'HASH_MISMATCH', message: expect.stringContaining('pack.js') },
    ]);
    expect(importCode).not.toHaveBeenCalled();
    expect(registry.packs()).toEqual([]);
  });

  it('refuses CSS whose hash differs, CSS the ref does not pin and a pinned CSS that is missing', async () => {
    const loader = makeLoader();
    const beta = await files('beta', 'beta v1', betaData(), { css: BETA_CSS });
    const changed = await loader.load([{ ...beta, css: `${BETA_CSS} ` }]);
    expect(changed.failed[0]).toMatchObject({ id: 'beta', code: 'HASH_MISMATCH' });
    expect(changed.failed[0]?.message).toContain('pack.css');

    const unpinned: PackRef = {
      version: beta.ref.version,
      adapter: '1.0.0',
      sha256: beta.ref.sha256,
    };
    const extra = await loader.load([{ ...beta, ref: unpinned }]);
    expect(extra.failed[0]).toMatchObject({ code: 'HASH_MISMATCH' });

    const withoutCss: PackFiles = { id: beta.id, ref: beta.ref, code: beta.code, data: beta.data };
    const missing = await loader.load([withoutCss]);
    expect(missing.failed[0]).toMatchObject({ code: 'HASH_MISMATCH' });
    expect(missing.failed[0]?.message).toContain('missing');
    expect(importCode).not.toHaveBeenCalled();
    expect(styleOf('beta')).toBeNull();
  });

  it('refuses pack data that breaks the schema, names another id or another version', async () => {
    const loader = makeLoader();
    const broken = await loader.load([
      await files('alpha', 'alpha v1', { ...alphaData(), components: 'none' }),
    ]);
    expect(broken.failed[0]).toMatchObject({ id: 'alpha', code: 'INVALID_PACK' });
    expect(broken.failed[0]?.message).toContain('components');

    const otherId = await loader.load([await files('gamma', 'alpha v1', alphaData())]);
    expect(otherId.failed[0]).toMatchObject({ id: 'gamma', code: 'INVALID_PACK' });

    const otherVersion = await loader.load([
      await files('alpha', 'alpha v1', alphaData(), { ref: { version: '9.9.9' } }),
    ]);
    expect(otherVersion.failed[0]).toMatchObject({ code: 'INVALID_PACK' });
    expect(otherVersion.failed[0]?.message).toContain('9.9.9');

    const nothing = await loader.load([await files('alpha', 'alpha v1', null)]);
    expect(nothing.failed[0]).toMatchObject({ code: 'INVALID_PACK' });
    expect(registry.packs()).toEqual([]);
  });

  it('refuses a pack whose code lacks an export, naming the key', async () => {
    const loader = makeLoader();
    const result = await loader.load([await files('beta', 'beta no box', betaData())]);
    expect(result.failed).toEqual([
      { id: 'beta', code: 'MISSING_EXPORT', message: expect.stringContaining('beta-lib#Box') },
    ]);
    const factory = await loader.load([await files('alpha', 'alpha bad factory', alphaData())]);
    expect(factory.failed[0]).toMatchObject({ code: 'MISSING_EXPORT' });
    expect(factory.failed[0]?.message).toContain('alpha-lib#createAlphaTheme (not a function)');
    const table = await loader.load([await files('alpha', 'no table', alphaData())]);
    expect(table.failed[0]?.message).toContain('linklyExports');
    expect(registry.packs()).toEqual([]);
  });

  it('reports code that throws as IMPORT_FAILED and still loads the other pack', async () => {
    const loader = makeLoader();
    const result = await loader.load([
      await files('alpha', 'syntax error here', alphaData()),
      await files('beta', 'beta v1', betaData(), { css: BETA_CSS }),
    ]);
    expect(result.loaded).toEqual(['beta']);
    expect(result.failed).toEqual([
      { id: 'alpha', code: 'IMPORT_FAILED', message: expect.stringContaining('Unexpected token') },
    ]);
    expect(registry.packs().map((pack) => pack.id)).toEqual(['beta']);
  });

  it('does not load a pack again when the same ref comes back', async () => {
    const loader = makeLoader();
    const alpha = await files('alpha', 'alpha v1', alphaData());
    await loader.load([alpha]);
    const listener = vi.fn();
    registry.subscribe(listener);
    const again = await loader.load([alpha]);
    expect(again).toEqual({ loaded: ['alpha'], failed: [] });
    expect(importCode).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('replaces a pack whose ref changed', async () => {
    const loader = makeLoader();
    await loader.load([await files('alpha', 'alpha v1', alphaData())]);
    const result = await loader.load([await files('alpha', 'alpha v2', alphaData('1.1.0'))]);
    expect(result.loaded).toEqual(['alpha']);
    expect(importCode).toHaveBeenLastCalledWith('alpha v2');
    expect(registry.packs().map((pack) => pack.version)).toEqual(['1.1.0']);
    expect(loader.loaded()[0]?.ref.version).toBe('1.1.0');
  });

  it('removes a pack the list leaves out, with its style; an empty list removes all', async () => {
    const loader = makeLoader();
    await loader.load([
      await files('alpha', 'alpha v1', alphaData()),
      await files('beta', 'beta v1', betaData(), { css: BETA_CSS }),
    ]);
    await loader.load([await files('alpha', 'alpha v1', alphaData())]);
    expect(registry.packs().map((pack) => pack.id)).toEqual(['alpha']);
    expect(styleOf('beta')).toBeNull();
    const empty = await loader.load([]);
    expect(empty).toEqual({ loaded: [], failed: [] });
    expect(registry.packs()).toEqual([]);
    expect(loader.loaded()).toEqual([]);
  });

  it('refuses a pack whose id is registered by someone else (ui-kit)', async () => {
    registry.registerPack({ ...betaData(), id: 'taken' });
    const loader = makeLoader();
    const result = await loader.load([
      await files('taken', 'beta v1', { ...betaData(), id: 'taken' }),
    ]);
    expect(result.failed[0]).toMatchObject({ id: 'taken', code: 'INVALID_PACK' });
    expect(result.failed[0]?.message).toContain('registered');
  });

  it('runs calls one after another in call order', async () => {
    const loader = makeLoader();
    const alpha = await files('alpha', 'alpha v1', alphaData());
    const [first, second] = await Promise.all([loader.load([alpha]), loader.load([])]);
    expect(first.loaded).toEqual(['alpha']);
    expect(second.loaded).toEqual([]);
    expect(registry.packs()).toEqual([]);
  });
});

describe('sizeProblem', () => {
  it('takes a file of exactly the limit and refuses one byte more', () => {
    expect(sizeProblem('code', PACK_CODE_MAX_BYTES)).toBeUndefined();
    expect(sizeProblem('code', PACK_CODE_MAX_BYTES + 1)).toContain('pack.js');
    expect(sizeProblem('css', PACK_CSS_MAX_BYTES)).toBeUndefined();
    expect(sizeProblem('css', PACK_CSS_MAX_BYTES + 1)).toContain('pack.css');
    expect(sizeProblem('code', 0)).toBeUndefined();
  });

  it('is what refuses an oversized pack as INVALID_PACK before hashing', async () => {
    const digest = vi.fn(sha256Hex);
    const loader = createPackLoader({ registry, document, importCode, shareModules, digest });
    const alpha = await files('alpha', 'alpha v1', alphaData());
    // 2 MiB + 1 byte of CSS: small enough to build in a test, over the CSS limit.
    const css = 'a'.repeat(PACK_CSS_MAX_BYTES + 1);
    const result = await loader.load([{ ...alpha, css }]);
    expect(result.failed[0]).toMatchObject({ code: 'INVALID_PACK' });
    expect(digest).not.toHaveBeenCalled();
  });
});

describe('sha256Hex', () => {
  it('gives the SHA-256 of the bytes as lowercase hex', async () => {
    expect(await hash('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await hash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('fillSharedModules', () => {
  it('puts every shared module at the global once, the runtime React included', () => {
    const target: Record<string, unknown> = {};
    fillSharedModules(target);
    const shared = target[SHARED_GLOBAL] as Record<string, unknown>;
    expect(Object.keys(shared).sort()).toEqual([...SHARED_MODULES].sort());
    expect(shared['react']).toBe(React);
    expect(shared).toBe(RUNTIME_SHARED_MODULES);
    fillSharedModules(target, { react: 'other' });
    expect(target[SHARED_GLOBAL]).toBe(shared);
  });

  it('fills the real global before the first pack is imported', async () => {
    const holder = globalThis as Record<string, unknown>;
    const before = holder[SHARED_GLOBAL];
    delete holder[SHARED_GLOBAL];
    try {
      const seen: unknown[] = [];
      const loader = createPackLoader({
        registry,
        document,
        importCode: async (code) => {
          seen.push(holder[SHARED_GLOBAL]);
          return MODULES[code];
        },
      });
      await loader.load([await files('beta', 'beta v1', betaData())]);
      expect(seen).toEqual([RUNTIME_SHARED_MODULES]);
    } finally {
      if (before === undefined) delete holder[SHARED_GLOBAL];
      else holder[SHARED_GLOBAL] = before;
    }
  });
});

describe('importBlobModule', () => {
  // jsdom has no Blob URLs: the fake hands out a data: URL, which Node can import.
  const { createObjectURL, revokeObjectURL } = URL;
  const useUrl = (url: string) => {
    const create = vi.fn<(blob: Blob) => string>(() => url);
    const revoke = vi.fn<(url: string) => void>();
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
    return { create, revoke };
  };
  afterEach(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  it('returns the module and revokes the one URL it made, once', async () => {
    const url = 'data:text/javascript,export const answer = 42;';
    const { create, revoke } = useUrl(url);
    const module = (await importBlobModule('export const answer = 42;')) as { answer: number };
    expect(module.answer).toBe(42);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(revoke.mock.calls).toEqual([[url]]);
  });

  it('revokes the one URL it made, once, when the import throws', async () => {
    const url = 'data:text/javascript,throw new Error("import broke");';
    const { create, revoke } = useUrl(url);
    await expect(importBlobModule('throw new Error("import broke");')).rejects.toThrow(
      'import broke',
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke.mock.calls).toEqual([[url]]);
  });
});
