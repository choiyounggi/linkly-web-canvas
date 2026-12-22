import { describe, expect, it, vi } from 'vitest';
import { RegistryError } from './errors';
import { createRegistry, PRIORITY_CATEGORIES } from './registry';
import { component, fakeComponent, manifest, pack } from './test-helpers';
import type { ComponentPack, ThemeSpec } from './types';

type Fake = { displayName: string };

const uiKit = (): ComponentPack<Fake> =>
  pack('@linkly/ui-kit', [
    component('Text', { category: '기본' }),
    component('Input', { category: '폼' }),
    component('Button', { category: '기본' }),
    component('Table', { category: '데이터' }),
  ]);

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof RegistryError) return error.code;
    throw error;
  }
  return undefined;
};

describe('createRegistry: lookup', () => {
  it('finds a registered component by pack and name, with its pack id', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    const entry = registry.get({ pack: '@linkly/ui-kit', name: 'Button' });
    expect(entry?.pack).toBe('@linkly/ui-kit');
    expect(entry?.manifest.name).toBe('Button');
    expect(entry?.component).toEqual(fakeComponent('Button'));
    expect(registry.require({ pack: '@linkly/ui-kit', name: 'Button' })).toBe(entry);
  });

  it('get returns undefined and require throws COMPONENT_NOT_FOUND for a missing component', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    for (const ref of [
      { pack: '@linkly/ui-kit', name: 'Missing' },
      { pack: 'mui', name: 'Button' },
      { pack: '', name: '' },
    ]) {
      expect(registry.get(ref)).toBeUndefined();
      expect(codeOf(() => registry.require(ref))).toBe('COMPONENT_NOT_FOUND');
    }
    expect(() => registry.require({ pack: 'mui', name: 'Button' })).toThrow(
      'COMPONENT_NOT_FOUND: "Button" is not in pack "mui"',
    );
  });

  it('keeps the same name in two packs apart', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(pack('a', [component('Button', { importPath: 'a' })]));
    registry.registerPack(pack('b', [component('Button', { importPath: 'b' })]));
    expect(registry.get({ pack: 'a', name: 'Button' })?.manifest.importPath).toBe('a');
    expect(registry.get({ pack: 'b', name: 'Button' })?.manifest.importPath).toBe('b');
    expect(registry.list().map((entry) => entry.pack)).toEqual(['a', 'b']);
  });

  it('accepts a pack with zero components and lists nothing for it', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(pack('empty'));
    expect(registry.packs().map((p) => p.id)).toEqual(['empty']);
    expect(registry.list()).toEqual([]);
    expect(registry.categories()).toEqual([]);
  });

  it('an empty registry has no packs, categories or entries', () => {
    const registry = createRegistry();
    expect(registry.packs()).toEqual([]);
    expect(registry.categories()).toEqual([]);
    expect(registry.list({ search: 'a' })).toEqual([]);
  });
});

describe('createRegistry: registerPack errors', () => {
  it('rejects a second pack with the same id and keeps the first', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    expect(codeOf(() => registry.registerPack(pack('@linkly/ui-kit')))).toBe('DUPLICATE_PACK');
    expect(registry.list()).toHaveLength(4);
  });

  it('rejects two components with the same name in one pack and registers nothing', () => {
    const registry = createRegistry<Fake>();
    const listener = vi.fn();
    registry.subscribe(listener);
    const dup = pack('p', [component('Button'), component('Card'), component('Button')]);
    expect(() => registry.registerPack(dup)).toThrow(
      'DUPLICATE_COMPONENT: components.2.manifest.name: "Button" appears twice in pack "p"',
    );
    expect(registry.packs()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  // Packs may be built without defineComponent, so registerPack checks every manifest again.
  it.each<[string, unknown, string]>([
    ['empty id', pack(''), 'id'],
    ['id with a space', pack('my pack'), 'id'],
    ['non-semver version', pack('p', [], { version: '1.0' }), 'version'],
    ['components not an array', { ...pack('p'), components: {} }, 'components'],
    [
      'enum default outside options',
      pack('p', [
        {
          component: null,
          manifest: manifest({ props: { size: { type: 'enum', options: ['sm'], default: 'xl' } } }),
        } as never,
      ]),
      'components.0.manifest.props.size.default',
    ],
    [
      'lowercase component name',
      pack('p', [{ component: null, manifest: manifest({ name: 'button' }) } as never]),
      'components.0.manifest.name',
    ],
    [
      'provider without exportName',
      pack('p', [], { providers: [{ importPath: 'x' } as never] }),
      'providers.0.exportName',
    ],
    [
      'dependency version empty',
      pack('p', [], { dependencies: { react: '' } }),
      'dependencies.react',
    ],
    ['a function as theme', pack('p', [], { theme: (() => ({})) as never }), 'theme'],
    ['the removed themeBridge key', { ...pack('p'), themeBridge: () => ({}) }, '(root)'],
    ['unknown pack key', { ...pack('p'), extra: 1 }, '(root)'],
  ])('rejects %s with INVALID_PACK naming the path', (_case, input, path) => {
    const registry = createRegistry();
    let error: unknown;
    try {
      registry.registerPack(input as ComponentPack);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).code).toBe('INVALID_PACK');
    expect((error as RegistryError).message).toContain(`${path}:`);
    expect(registry.packs()).toEqual([]);
  });

  it.each([null, undefined, 'mui'])('rejects a non-object pack: %s', (input) => {
    expect(codeOf(() => createRegistry().registerPack(input as never))).toBe('INVALID_PACK');
  });

  it('accepts JSX attribute names as provider prop keys', () => {
    const registry = createRegistry();
    const props = { 'data-testid': 'root', 'aria-label': '앱', _x: 1, theme: {} };
    registry.registerPack(
      pack('p', [], { providers: [{ importPath: 'x', exportName: 'P', props }] }),
    );
    expect(registry.packs()[0]!.providers![0]!.props).toEqual(props);
  });

  it.each<[string, string]>([
    ['__proto__', '{"__proto__": 1}'],
    ['constructor', '{"constructor": 1}'],
    ['prototype', '{"prototype": 1}'],
    ['-x', '{"-x": 1}'],
    ['1x', '{"1x": 1}'],
    ['a b', '{"a b": 1}'],
    ['empty', '{"": 1}'],
  ])('rejects provider prop key %s naming the path', (_case, json) => {
    const props = JSON.parse(json) as Record<string, unknown>;
    const key = Object.keys(props)[0]!;
    expect(() =>
      createRegistry().registerPack(
        pack('p', [], { providers: [{ importPath: 'x', exportName: 'P', props }] }),
      ),
    ).toThrow(`INVALID_PACK: providers.0.props.${key}:`);
  });

  it('rejects provider props that refer to themselves', () => {
    const props: Record<string, unknown> = {};
    props['self'] = props;
    const cyclic = pack('p', [], { providers: [{ importPath: 'x', exportName: 'P', props }] });
    expect(() => createRegistry().registerPack(cyclic)).toThrow(
      /^INVALID_PACK: providers\.0\.props(\.self)+: refers to itself$/,
    );
  });
});

describe('createRegistry: categories, list and search', () => {
  it('puts 레이아웃·기본·폼·데이터 first in that order, then the rest in first-registered order', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(
      pack('a', [
        component('Chart', { category: '차트' }),
        component('Table', { category: '데이터' }),
        component('Nav', { category: '내비게이션' }),
        component('Button', { category: '기본' }),
      ]),
    );
    registry.registerPack(
      pack('b', [
        component('Stack', { category: '레이아웃' }),
        component('Map', { category: '지도' }),
      ]),
    );
    expect(registry.categories()).toEqual([
      '레이아웃',
      '기본',
      '데이터',
      '차트',
      '내비게이션',
      '지도',
    ]);
    expect(PRIORITY_CATEGORIES).toEqual(['레이아웃', '기본', '폼', '데이터']);
  });

  it('lists by category order, then by name', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    expect(registry.list().map((entry) => entry.manifest.name)).toEqual([
      'Button',
      'Text',
      'Input',
      'Table',
    ]);
  });

  it('filters by category, and an unknown category gives an empty list', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    expect(registry.list({ category: '기본' }).map((e) => e.manifest.name)).toEqual([
      'Button',
      'Text',
    ]);
    expect(registry.list({ category: '없는 분류' })).toEqual([]);
    expect(registry.list({ category: '' })).toEqual([]);
  });

  it('searches names case-insensitively, ignoring outer spaces', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    expect(registry.list({ search: '  bUt ' }).map((e) => e.manifest.name)).toEqual(['Button']);
    expect(registry.list({ search: 't', category: '기본' }).map((e) => e.manifest.name)).toEqual([
      'Button',
      'Text',
    ]);
    expect(registry.list({ search: 'zzz' })).toEqual([]);
  });

  it('also searches the label, and a component without one by name only', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(
      pack('p', [
        component('Button', { label: '버튼' }),
        component('Card', { label: 'Info Card' }),
        component('Text'),
      ]),
    );
    expect(registry.list({ search: '버튼' }).map((e) => e.manifest.name)).toEqual(['Button']);
    expect(registry.list({ search: ' INFO ' }).map((e) => e.manifest.name)).toEqual(['Card']);
    expect(registry.list({ search: 'te' }).map((e) => e.manifest.name)).toEqual(['Text']);
  });

  it('matches Korean in either Unicode form (NFD search, NFC label and the reverse)', () => {
    const registry = createRegistry<Fake>();
    const nfc = '버튼'.normalize('NFC');
    const nfd = '버튼'.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    registry.registerPack(pack('p', [component('Button', { label: nfc })]));
    registry.registerPack(pack('q', [component('Card', { label: `${nfd} 카드` })]));
    expect(registry.list({ search: nfd }).map((e) => e.manifest.name)).toEqual(['Button', 'Card']);
    expect(registry.list({ search: nfc }).map((e) => e.manifest.name)).toEqual(['Button', 'Card']);
  });

  it('treats an empty or blank search as no filter', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    expect(registry.list({ search: '' })).toHaveLength(4);
    expect(registry.list({ search: '   ' })).toHaveLength(4);
  });

  it('drops a category once the last pack using it is unregistered', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(uiKit());
    registry.registerPack(pack('charts', [component('Chart', { category: '차트' })]));
    expect(registry.unregisterPack('charts')).toBe(true);
    expect(registry.categories()).toEqual(['기본', '폼', '데이터']);
    expect(registry.get({ pack: 'charts', name: 'Chart' })).toBeUndefined();
  });
});

describe('createRegistry: subscribe', () => {
  it('notifies after registerPack and unregisterPack, not for an unknown id', () => {
    const registry = createRegistry<Fake>();
    const seen: string[][] = [];
    registry.subscribe(() => seen.push(registry.packs().map((p) => p.id)));
    registry.registerPack(pack('a'));
    expect(registry.unregisterPack('missing')).toBe(false);
    expect(registry.unregisterPack('a')).toBe(true);
    expect(seen).toEqual([['a'], []]);
  });

  it('does not notify a listener after it unsubscribes, and unsubscribing twice is harmless', () => {
    const registry = createRegistry<Fake>();
    const kept = vi.fn();
    const dropped = vi.fn();
    registry.subscribe(kept);
    const unsubscribe = registry.subscribe(dropped);
    registry.registerPack(pack('a'));
    unsubscribe();
    unsubscribe();
    registry.registerPack(pack('b'));
    expect(kept).toHaveBeenCalledTimes(2);
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it('does not notify when registerPack fails', () => {
    const registry = createRegistry<Fake>();
    const listener = vi.fn();
    registry.subscribe(listener);
    expect(codeOf(() => registry.registerPack(pack('')))).toBe('INVALID_PACK');
    expect(listener).not.toHaveBeenCalled();
  });

  it('passes a throwing listener to onListenerError, notifies the rest, and does not throw', () => {
    const onListenerError = vi.fn();
    const registry = createRegistry<Fake>({ onListenerError });
    const boom = new Error('boom');
    const before = vi.fn();
    const after = vi.fn();
    const thrower = (): void => {
      throw boom;
    };
    registry.subscribe(before);
    registry.subscribe(thrower);
    registry.subscribe(after);
    expect(() => registry.registerPack(pack('a'))).not.toThrow();
    expect(registry.unregisterPack('a')).toBe(true);
    expect(before).toHaveBeenCalledTimes(2);
    expect(after).toHaveBeenCalledTimes(2);
    expect(onListenerError).toHaveBeenCalledTimes(2);
    expect(onListenerError).toHaveBeenNthCalledWith(1, boom, thrower);
    expect(registry.packs()).toEqual([]);
  });

  it('keeps notifying when onListenerError throws, and rethrows both errors in microtasks', () => {
    const scheduled: (() => void)[] = [];
    vi.stubGlobal('queueMicrotask', (callback: () => void) => scheduled.push(callback));
    try {
      const boom = new Error('boom');
      const handlerBoom = new Error('handler boom');
      const registry = createRegistry<Fake>({
        onListenerError: () => {
          throw handlerBoom;
        },
      });
      const second = vi.fn();
      registry.subscribe(() => {
        throw boom;
      });
      registry.subscribe(second);
      expect(() => registry.registerPack(pack('a'))).not.toThrow();
      expect(registry.packs().map((p) => p.id)).toEqual(['a']);
      expect(second).toHaveBeenCalledTimes(1);
      expect(scheduled).toHaveLength(2);
      expect(() => scheduled[0]!()).toThrow(boom);
      expect(() => scheduled[1]!()).toThrow(handlerBoom);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips a listener that an earlier listener unsubscribed during the same notification', () => {
    const registry = createRegistry<Fake>();
    const second = vi.fn();
    let unsubscribeSecond = (): void => {};
    const first = vi.fn(() => unsubscribeSecond());
    registry.subscribe(first);
    unsubscribeSecond = registry.subscribe(second);
    registry.registerPack(pack('a'));
    registry.registerPack(pack('b'));
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).not.toHaveBeenCalled();
  });

  it('treats each subscribe of the same function as its own subscription', () => {
    const registry = createRegistry<Fake>();
    const listener = vi.fn();
    const stopFirst = registry.subscribe(listener);
    registry.subscribe(listener);
    registry.registerPack(pack('a'));
    expect(listener).toHaveBeenCalledTimes(2);
    stopFirst();
    stopFirst();
    registry.registerPack(pack('b'));
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('by default rethrows a listener error in a microtask, not in the caller', () => {
    const scheduled: (() => void)[] = [];
    vi.stubGlobal('queueMicrotask', (callback: () => void) => scheduled.push(callback));
    try {
      const registry = createRegistry<Fake>();
      const boom = new Error('boom');
      const after = vi.fn();
      registry.subscribe(() => {
        throw boom;
      });
      registry.subscribe(after);
      expect(() => registry.registerPack(pack('a'))).not.toThrow();
      expect(after).toHaveBeenCalledTimes(1);
      expect(scheduled).toHaveLength(1);
      expect(() => scheduled[0]!()).toThrow(boom);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('createRegistry: pack source', () => {
  const withSource = (source: unknown) => pack('p', [], { source: source as never });

  it('keeps valid source files, always and globalCss, frozen and copied', () => {
    const files = {
      'src/design/components/Button.tsx': 'export const Button = 1;\n',
      'src/components/forms/Field_2.ts': 'export {};\n',
      'src/design/ui-kit.css': '.a {}\n',
      'src/components/a..b.tsx': 'x',
      'src/lib/utils.ts': 'export {};\n',
      'components.json': '{}\n',
      'postcss.config.mjs': 'export default {};\n',
    };
    const input = withSource({
      files,
      always: ['src/lib/utils.ts', 'components.json'],
      globalCss: ['src/design/ui-kit.css'],
    });
    const registry = createRegistry();
    registry.registerPack(input);
    files['src/design/ui-kit.css'] = 'changed';
    const source = registry.packs()[0]!.source!;
    expect(source.files['src/design/ui-kit.css']).toBe('.a {}\n');
    expect(Object.keys(source.files)).toHaveLength(7);
    expect(source.always).toEqual(['src/lib/utils.ts', 'components.json']);
    expect(source.globalCss).toEqual(['src/design/ui-kit.css']);
    expect(Object.isFrozen(source.files)).toBe(true);
    expect(Object.isFrozen(source.always)).toBe(true);
  });

  it('accepts a pack without source and empty files (boundary)', () => {
    const registry = createRegistry();
    registry.registerPack(pack('npm-lib', [], { dependencies: { '@mui/material': '7.0.0' } }));
    registry.registerPack(withSource({ files: {} }));
    expect(registry.packs()[0]!.source).toBeUndefined();
    expect(registry.packs()[1]!.source).toEqual({ files: {} });
  });

  it.each<[string, unknown, string]>([
    [
      'a parent segment',
      { files: { 'src/../x.tsx': 'x' } },
      'source.files.src/../x.tsx: "src/../x.tsx"',
    ],
    ['a leading parent segment', { files: { '../x.tsx': 'x' } }, 'source.files.../x.tsx:'],
    [
      'an absolute path',
      { files: { '/src/abs.tsx': 'x' } },
      'source.files./src/abs.tsx: "/src/abs.tsx"',
    ],
    ['a path outside src/', { files: { 'lib/a.ts': 'x' } }, 'source.files.lib/a.ts: "lib/a.ts"'],
    ['a root .ts file', { files: { 'vite.config.ts': 'x' } }, 'source.files.vite.config.ts:'],
    [
      'a root file not on the list',
      { files: { 'package.json': '{}' } },
      'source.files.package.json:',
    ],
    ['a list file inside src/', { files: { 'src/components.json': '{}' } }, 'source.files.src/'],
    ['src/ itself', { files: { 'src/.ts': 'x' } }, 'source.files.src/.ts:'],
    ['a .js file', { files: { 'src/a.js': 'x' } }, 'source.files.src/a.js: "src/a.js"'],
    ['a middle parent segment', { files: { 'src/a/../b.ts': 'x' } }, 'source.files.src/a/../b.ts:'],
    ['a dot segment', { files: { 'src/a/./b.ts': 'x' } }, 'source.files.src/a/./b.ts:'],
    ['a trailing slash', { files: { 'src/a/': 'x' } }, 'source.files.src/a/:'],
    ['a backslash', { files: { 'src/a\\b.ts': 'x' } }, 'source.files.src/a\\b.ts:'],
    ['an empty file', { files: { 'src/a.css': '' } }, 'source.files.src/a.css:'],
    [
      'always not in files',
      { files: { 'src/a.ts': 'x' }, always: ['src/lib/utils.ts'] },
      'source.always.0: "src/lib/utils.ts" is not in files',
    ],
    [
      'globalCss not in files',
      { files: { 'src/a.css': 'x' }, globalCss: ['src/b.css'] },
      'source.globalCss.0: "src/b.css" is not a .css file in files',
    ],
    [
      'globalCss that is not CSS',
      { files: { 'src/a.tsx': 'x' }, globalCss: ['src/a.tsx'] },
      'source.globalCss.0: "src/a.tsx"',
    ],
    [
      'two paths that differ only in case',
      { files: { 'src/Tokens.css': 'x', 'src/tokens.css': 'y' } },
      'source.files.src/tokens.css: "src/tokens.css" and "src/Tokens.css" differ only in case',
    ],
    [
      'two component paths that differ only in case',
      { files: { 'src/c/Button.tsx': 'x', 'src/c/button.tsx': 'y' } },
      '"src/c/button.tsx" and "src/c/Button.tsx" differ only in case',
    ],
    [
      'a file named like another file’s folder',
      { files: { 'src/c/a.tsx': 'x', 'src/c/a.tsx/b.tsx': 'y' } },
      'source.files.src/c/a.tsx: "src/c/a.tsx" is a file and the folder of "src/c/a.tsx/b.tsx"',
    ],
    [
      'a file named like a folder in another case',
      { files: { 'src/c/A.tsx/b.tsx': 'y', 'src/c/a.tsx': 'x' } },
      '"src/c/a.tsx" is a file and the folder of "src/c/A.tsx/b.tsx"',
    ],
    ['files missing', { globalCss: [] }, 'source.files:'],
    ['an unknown key', { files: {}, extra: 1 }, 'source:'],
  ])('rejects %s with INVALID_PACK naming the path', (_case, source, message) => {
    const registry = createRegistry();
    expect(() => registry.registerPack(withSource(source))).toThrow(`INVALID_PACK: `);
    expect(() => registry.registerPack(withSource(source))).toThrow(message);
    expect(registry.packs()).toEqual([]);
  });
});

describe('createRegistry: immutability', () => {
  it('throws a TypeError (strict mode) when a returned manifest or pack is changed', () => {
    const registry = createRegistry<Fake>();
    registry.registerPack(
      pack(
        'p',
        [component('Select', { props: { size: { type: 'enum', options: ['sm', 'md'] } } })],
        {
          providers: [{ importPath: 'x', exportName: 'P', props: { theme: { mode: 'dark' } } }],
          dependencies: { x: '1.0.0' },
        },
      ),
    );
    const entry = registry.require({ pack: 'p', name: 'Select' });
    const [registered] = registry.packs();
    const attempts: (() => void)[] = [
      () => ((entry.manifest as { name: string }).name = 'Other'),
      () => (entry.manifest.props['size'] as { options: string[] }).options.push('lg'),
      () => ((entry as { pack: string }).pack = 'q'),
      () => (registered!.components.length = 0),
      () => ((registered!.dependencies as Record<string, string>)['y'] = '2.0.0'),
      () => ((registered!.providers![0]!.props!['theme'] as { mode: string }).mode = 'light'),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(TypeError);
    expect(registry.require({ pack: 'p', name: 'Select' }).manifest.props['size']).toEqual({
      type: 'enum',
      options: ['sm', 'md'],
    });
  });

  it('is not affected when the caller changes the pack it registered', () => {
    const registry = createRegistry<Fake>();
    const input = pack('p', [], {
      dependencies: { x: '1.0.0' },
      providers: [{ importPath: 'x', exportName: 'P', props: { theme: { mode: 'dark' } } }],
    });
    registry.registerPack(input);
    input.dependencies['y'] = '2.0.0';
    input.components.push(component('Late'));
    (input.providers![0]!.props!['theme'] as { mode: string }).mode = 'light';
    const [registered] = registry.packs();
    expect(registered!.dependencies).toEqual({ x: '1.0.0' });
    expect(registered!.components).toEqual([]);
    expect(registered!.providers![0]!.props).toEqual({ theme: { mode: 'dark' } });
    expect(Object.isFrozen(input)).toBe(false);
  });

  it('keeps cssVars as a frozen copy, and has none for a pack without', () => {
    const registry = createRegistry();
    const cssVars: NonNullable<ComponentPack['cssVars']> = {
      '--primary': { token: 'color.primary', type: 'color' },
    };
    registry.registerPack(pack('p', [], { cssVars }));
    registry.registerPack(pack('plain'));
    cssVars['--primary']!.token = 'color.changed';
    const [stored, plain] = registry.packs();
    expect(stored?.cssVars).toEqual({ '--primary': { token: 'color.primary', type: 'color' } });
    expect(Object.isFrozen(stored?.cssVars?.['--primary'])).toBe(true);
    expect(plain).not.toHaveProperty('cssVars');
  });

  it('keeps the component by reference and the theme as a frozen copy', () => {
    const registry = createRegistry<Fake>();
    const button = component('Button');
    const theme: ThemeSpec = {
      map: { 'palette.primary.main': { token: 'color.primary', type: 'color' } },
    };
    registry.registerPack(pack('p', [button], { theme }));
    theme.map['palette.primary.main']!.token = 'color.changed';
    expect(registry.require({ pack: 'p', name: 'Button' }).component).toBe(button.component);
    expect(registry.packs()[0]?.theme?.map['palette.primary.main']?.token).toBe('color.primary');
    expect(Object.isFrozen(registry.packs()[0]?.theme?.map)).toBe(true);
    expect(Object.isFrozen(button.component)).toBe(false);
  });
});
