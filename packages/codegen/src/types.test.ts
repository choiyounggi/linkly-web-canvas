// Props interface types (T2.3) and the developer file generatePage writes.
import type { CanvasDocument } from '@linkly/ir';
import type { ComponentManifest } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { CodegenError, generatePage, type GeneratedPage } from './index';
import { node, pack, pageDoc, testRegistry, text } from './test-helpers';

/** `kit`: components with data props that have fields, a slot and custom signatures. */
const KIT: { id: string; manifests: ComponentManifest[] } = {
  id: 'kit',
  manifests: [
    {
      name: 'Profile',
      category: '데이터',
      importPath: '@/design/components/Profile',
      props: {
        people: { type: 'data', shape: 'array', fields: { name: 'string', age: 'number' } },
        owner: { type: 'data', shape: 'object', fields: { admin: 'boolean' } },
        footer: { type: 'slot' },
        tone: { type: 'enum', options: ['ghost', 'solid'] },
        mode: { type: 'enum', options: ['dark', 'light'] },
        abx: { type: 'enum', options: ['a', 'b', 'x'] },
        bcx: { type: 'enum', options: ['b', 'c', 'x'] },
        ac: { type: 'enum', options: ['a', 'c'] },
        rows: { type: 'data', shape: 'array' },
        onPick: { type: 'event', signature: '(id: string, index: number) => void' },
        onBroken: { type: 'event', signature: 'void; import x' },
        onSelect: { type: 'event', signature: '(value: string) => void' },
      },
      style: { target: 'className' },
      defaultSize: { width: 'hug', height: 'hug' },
      canHaveChildren: false,
    },
    {
      name: 'SyntheticEvent',
      category: '기본',
      importPath: '@/design/components/SyntheticEvent',
      props: {},
      style: { target: 'className' },
      defaultSize: { width: 'hug', height: 'hug' },
      canHaveChildren: false,
    },
  ],
};
const registry = testRegistry([KIT]);
const generate = (doc: CanvasDocument) => generatePage(doc, 'p1', { registry });
const file = (page: GeneratedPage, kind: 'view' | 'developer'): string =>
  page.files[kind === 'view' ? 0 : 3]?.content ?? '';
const viewOf = async (doc: CanvasDocument) => file(await generate(doc), 'view');
const kit = (id: string, extra: Parameters<typeof pack>[2]) => pack(id, 'Profile', extra, 'kit');

async function failure(doc: CanvasDocument): Promise<CodegenError> {
  const error: unknown = await generate(doc).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('props interface: binding types', () => {
  it('types text, number and boolean bindings and merges paths into one object', async () => {
    const out = await viewOf(
      pageDoc(
        ['b', 'c'],
        [
          pack('b', 'Button', {
            props: {
              label: { bind: 'user.name' },
              count: { bind: 'stats.total' },
              disabled: { bind: 'busy' },
            },
          }),
          pack('c', 'Card', { props: { title: { bind: 'user.address.city' } } }),
        ],
      ),
    );
    expect(out).toContain(
      [
        '  busy: boolean;',
        '  stats: { total: number };',
        '  user: { address: { city: string }; name: string };',
      ].join('\n'),
    );
  });

  it('types an enum binding as the union of its options', async () => {
    const out = await viewOf(
      pageDoc(['b'], [pack('b', 'Button', { props: { variant: { bind: 'tone' } } })]),
    );
    expect(out).toContain("  tone: 'primary' | 'ghost';");
  });

  it('types data with fields as Array<{…}> and {…}, without fields as Array<Record> and Record', async () => {
    const out = await viewOf(
      pageDoc(
        ['p', 'c'],
        [
          kit('p', { props: { people: { bind: 'people' }, owner: { bind: 'owner' } } }),
          pack('c', 'Chart', { props: { series: { bind: 'series' }, options: { bind: 'opts' } } }),
        ],
      ),
    );
    expect(out).toContain('  opts: Record<string, unknown>;');
    expect(out).toContain('  owner: { admin: boolean };');
    expect(out).toContain('  people: Array<{ name: string; age: number }>;');
    expect(out).toContain('  series: Array<Record<string, unknown>>;');
  });

  it('gives a path used as an enum and as text the enum, which fits both props', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b', 'c'],
        [
          pack('a', 'Button', { props: { label: { bind: 'value' } } }),
          pack('b', 'Button', { props: { variant: { bind: 'value' } } }),
          pack('c', 'Button', { props: { label: { bind: 'value' } } }),
        ],
      ),
    );
    expect(out).toContain("  value: 'primary' | 'ghost';");
  });

  it('gives a slot used as text string, and data with fields over data without', async () => {
    const out = await viewOf(
      pageDoc(
        ['p', 'b', 'q'],
        [
          kit('p', { props: { footer: { bind: 'note' }, rows: { bind: 'list' } } }),
          pack('b', 'Button', { props: { label: { bind: 'note' } } }),
          kit('q', { props: { people: { bind: 'list' } } }),
        ],
      ),
    );
    expect(out).toContain('  list: Array<{ name: string; age: number }>;');
    expect(out).toContain('  note: string;');
    expect(out).not.toContain('ReactNode');
  });

  it('gives two enums on one path the options they share', async () => {
    const out = await viewOf(
      pageDoc(
        ['b', 'p'],
        [
          pack('b', 'Button', { props: { variant: { bind: 'tone' } } }),
          kit('p', { props: { tone: { bind: 'tone' } } }),
        ],
      ),
    );
    expect(out).toContain("  tone: 'ghost';");
  });

  it('rejects a path used as a number and as text, naming the path and both nodes', async () => {
    const error = await failure(
      pageDoc(
        ['a', 'b'],
        [
          pack('a', 'Button', { props: { label: { bind: 'stats.value' } } }),
          pack('b', 'Button', { props: { count: { bind: 'stats.value' } } }),
        ],
      ),
    );
    expect(error.code).toBe('BIND_TYPE_CONFLICT');
    expect(error.nodeId).toBe('b');
    expect(error.message).toContain('binding stats.value on node b needs number');
    expect(error.message).toContain('string for node a');
  });

  it('names the narrowed type when no single earlier use clashes', async () => {
    // {a,b,x} ∩ {b,c,x} = {b,x}; {a,c} overlaps each of them alone but not {b,x}.
    const error = await failure(
      pageDoc(
        ['k1', 'k2', 'k3'],
        [
          kit('k1', { props: { abx: { bind: 'letter' } } }),
          kit('k2', { props: { bcx: { bind: 'letter' } } }),
          kit('k3', { props: { ac: { bind: 'letter' } } }),
        ],
      ),
    );
    expect(error.code).toBe('BIND_TYPE_CONFLICT');
    expect(error.nodeId).toBe('k3');
    expect(error.message).toContain(
      'needs "a" | "c", which does not fit "b" | "x" narrowed from nodes k1, k2',
    );
  });

  it('rejects two enums with no option in common, naming the use that clashes', async () => {
    const error = await failure(
      pageDoc(
        ['a', 'b', 'p'],
        [
          pack('a', 'Button', { props: { label: { bind: 'tone' } } }),
          pack('b', 'Button', { props: { variant: { bind: 'tone' } } }),
          kit('p', { props: { mode: { bind: 'tone' } } }),
        ],
      ),
    );
    expect(error.code).toBe('BIND_TYPE_CONFLICT');
    expect(error.nodeId).toBe('p');
    expect(error.message).toContain(
      'needs "dark" | "light", which does not fit "primary" | "ghost" for node b',
    );
  });

  it('rejects data used both as an array and as an object, and fields that differ', async () => {
    const shapes = await failure(
      pageDoc(
        ['p', 'q'],
        [
          kit('p', { props: { people: { bind: 'x' } } }),
          kit('q', { props: { owner: { bind: 'x' } } }),
        ],
      ),
    );
    expect(shapes.code).toBe('BIND_TYPE_CONFLICT');
    const slot = await failure(
      pageDoc(
        ['p', 'q'],
        [
          kit('p', { props: { footer: { bind: 'x' } } }),
          kit('q', { props: { rows: { bind: 'x' } } }),
        ],
      ),
    );
    expect(slot.code).toBe('BIND_TYPE_CONFLICT');
  });

  it('types image src and alt bindings as string', async () => {
    const out = await viewOf(
      pageDoc(
        ['i'],
        [
          node('i', {
            kind: 'image',
            layout: { mode: 'none' },
            props: { src: { bind: 'photo.url' }, alt: { bind: 'photo.alt' } },
          }),
        ],
      ),
    );
    expect(out).toContain('  photo: { alt: string; url: string };');
  });

  it('types a slot binding as ReactNode and imports it from react', async () => {
    const out = await viewOf(pageDoc(['p'], [kit('p', { props: { footer: { bind: 'footer' } } })]));
    expect(out).toContain("import type { ReactNode } from 'react';");
    expect(out).toContain('  footer: ReactNode;');
  });

  it('rejects a path used both as a value and as an object with fields', async () => {
    const error = await failure(
      pageDoc(
        ['a', 'b'],
        [
          pack('a', 'Button', { props: { label: { bind: 'user' } } }),
          pack('b', 'Button', { props: { label: { bind: 'user.name' } } }),
        ],
      ),
    );
    expect(error.code).toBe('INVALID_BINDING');
    expect(error.nodeId).toBe('b');
    expect(error.message).toContain('first used by node a');
  });
});

describe('props interface: handler types', () => {
  it('uses the manifest signature for a component event', async () => {
    const out = await viewOf(
      pageDoc(['p'], [kit('p', { events: { onPick: 'onPerson', onSelect: 'onChoose' } })]),
    );
    expect(out).toContain('  onChoose?: (value: string) => void;');
    expect(out).toContain('  onPerson?: (id: string, index: number) => void;');
    expect(out).not.toContain("from 'react'");
  });

  it('gives an HTML element event a SyntheticEvent handler and aliases a component named like it', async () => {
    const out = await viewOf(
      pageDoc(
        ['t', 's'],
        [text('t', 'x', { events: { onClick: 'onTap' } }), pack('s', 'SyntheticEvent', {}, 'kit')],
      ),
    );
    expect(out).toContain("import type { SyntheticEvent } from 'react';");
    expect(out).toContain('  onTap?: (event: SyntheticEvent<HTMLElement>) => void;');
    expect(out).toContain(
      "import { SyntheticEvent as SyntheticEvent2 } from '@/design/components/SyntheticEvent';",
    );
    expect(out).toContain('<SyntheticEvent2 />');
  });

  it('rejects an invalid signature on the node that uses the event', async () => {
    const error = await failure(pageDoc(['p'], [kit('p', { events: { onBroken: 'onX' } })]));
    expect(error.code).toBe('INVALID_EVENT_SIGNATURE');
    expect(error.nodeId).toBe('p');
  });

  it('ignores an invalid signature no node uses', async () => {
    expect(await viewOf(pageDoc(['p'], [kit('p', {})]))).toContain('<Profile />');
  });

  it('rejects one handler used with two signatures, naming both nodes', async () => {
    const error = await failure(
      pageDoc(
        ['b', 'p'],
        [
          pack('b', 'Button', { events: { onClick: 'onGo' } }),
          kit('p', { events: { onSelect: 'onGo' } }),
        ],
      ),
    );
    expect(error.code).toBe('HANDLER_SIGNATURE_CONFLICT');
    expect(error.nodeId).toBe('p');
    expect(error.message).toContain('node b');
    expect(error.message).toContain('node p');
  });

  it('accepts one handler used twice with the same signature', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b'],
        [
          pack('a', 'Button', { events: { onClick: 'onGo' } }),
          pack('b', 'Button', { events: { onClick: 'onGo' } }),
        ],
      ),
    );
    expect(out.match(/onGo\?:/g)).toHaveLength(1);
  });
});

describe('developer file', () => {
  it('renders the view with a typed empty example per binding and an empty function per handler', async () => {
    const page = await generate(
      pageDoc(
        ['p', 'b'],
        [
          kit('p', {
            props: {
              people: { bind: 'people' },
              owner: { bind: 'owner' },
              footer: { bind: 'footer' },
            },
            events: { onPick: 'onPerson' },
          }),
          pack('b', 'Button', {
            props: {
              variant: { bind: 'look.tone' },
              count: { bind: 'look.size' },
              label: { bind: 'look.title' },
            },
          }),
        ],
      ),
    );
    expect(page.files[3]?.path).toBe('src/pages/Home/Home.tsx');
    expect(page.files[3]?.kind).toBe('developer');
    expect(file(page, 'developer')).toBe(
      [
        "import { HomeView, type HomeViewProps } from './Home.view';",
        '',
        'export function Home() {',
        '  // TODO: API 연결',
        "  const footer: HomeViewProps['footer'] = null;",
        '  // TODO: API 연결',
        "  const look: HomeViewProps['look'] = { size: 0, title: '', tone: 'primary' };",
        '  // TODO: API 연결',
        "  const owner: HomeViewProps['owner'] = { admin: false };",
        '  // TODO: API 연결',
        "  const people: HomeViewProps['people'] = [];",
        '  const onPerson = () => {',
        '    // TODO: onPerson 처리',
        '  };',
        '  return <HomeView footer={footer} look={look} onPerson={onPerson} owner={owner} people={people} />;',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('gives a page without bindings or events an empty interface and a view with no props', async () => {
    const page = await generate(pageDoc(['b'], [pack('b', 'Button', { props: { label: 'x' } })]));
    expect(file(page, 'view')).toContain('export interface HomeViewProps {}');
    expect(file(page, 'developer')).toBe(
      [
        "import { HomeView } from './Home.view';",
        '',
        'export function Home() {',
        '  return <HomeView />;',
        '}',
        '',
      ].join('\n'),
    );
  });

  it.each([
    ['binding', { props: { label: { bind: 'HomeView' } } }],
    ['handler', { events: { onClick: 'HomeViewProps' } }],
  ])('rejects a %s named like the view it would shadow', async (_kind, extra) => {
    const error = await failure(pageDoc(['b'], [pack('b', 'Button', extra)]));
    expect(error.code).toBe('INVALID_BINDING');
    expect(error.nodeId).toBe('b');
  });

  it('gives the same bytes for the same document', async () => {
    const doc = pageDoc(
      ['b'],
      [pack('b', 'Button', { props: { label: { bind: 'a.b' } }, events: { onClick: 'onGo' } })],
    );
    const [first, second] = await Promise.all([generate(doc), generate(doc)]);
    expect(second).toEqual(first);
    expect(first.files).toHaveLength(4);
  });
});
