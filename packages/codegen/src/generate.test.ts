import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { CodegenError, generatePage, type GeneratedPage } from './index';
import { manifest, node, pack, pageDoc, testRegistry, text } from './test-helpers';

const NONE = { mode: 'none' } as const;
const RED = { color: '#f00' };

const generate = (doc: CanvasDocument, registry = testRegistry()) =>
  generatePage(doc, 'p1', { registry });
/** A generated file without its two header lines. */
const body = (content: string | undefined): string =>
  (content ?? '').split('\n').slice(2).join('\n');
const view = (page: GeneratedPage): string => body(page.files[0]?.content);
const css = (page: GeneratedPage): string => body(page.files[1]?.content);
const dts = (page: GeneratedPage): string => body(page.files[2]?.content);
const viewOf = async (doc: CanvasDocument, registry = testRegistry()) =>
  view(await generate(doc, registry));

/** The error generatePage rejects with. */
async function failure(doc: CanvasDocument, registry = testRegistry()): Promise<CodegenError> {
  const error: unknown = await generate(doc, registry).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('generatePage: files', () => {
  it('writes the view, CSS Module and its types under src/pages/<Name>/', async () => {
    const page = await generate(pageDoc([], [], { name: 'user list' }));
    expect(page.name).toBe('UserList');
    expect(page.files.map((f) => [f.path, f.kind])).toEqual([
      ['src/pages/UserList/UserList.view.tsx', 'generated'],
      ['src/pages/UserList/UserList.module.css', 'generated'],
      ['src/pages/UserList/UserList.module.css.d.ts', 'generated'],
      ['src/pages/UserList/UserList.tsx', 'developer'],
    ]);
  });

  it('heads each generated file with the notice and its lc-hash, the developer file with neither', async () => {
    const page = await generate(pageDoc([], []));
    const [viewFile, cssFile, dtsFile, developer] = page.files.map((f) => f.content);
    const lineHeader =
      /^\/\/ 자동 생성 파일\. 캔버스에서 수정하세요\.\n\/\/ lc-hash: [0-9a-f]{16}\n/;
    expect(viewFile).toMatch(lineHeader);
    expect(dtsFile).toMatch(lineHeader);
    expect(cssFile).toMatch(
      /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: [0-9a-f]{16} \*\/\n\.root \{/,
    );
    expect(developer).not.toContain('lc-hash');
    expect(developer).not.toContain('자동 생성');
  });

  it('gives an empty page one <main> with no class and an empty CSS file', async () => {
    const page = await generate(pageDoc([], [], { root: { layout: NONE } }));
    expect(view(page)).toBe(
      [
        "import styles from './Home.module.css';",
        '',
        'export interface HomeViewProps {}',
        '',
        'export function HomeView(props: HomeViewProps) {',
        '  return <main />;',
        '}',
        '',
      ].join('\n'),
    );
    expect(css(page)).toBe('');
    expect(dts(page)).toBe('declare const styles: {};\nexport default styles;\n');
  });

  it('gives a styled root with no children a self-closing <main> with the root class', async () => {
    const page = await generate(pageDoc([], []));
    expect(view(page)).toContain('return <main className={styles.root} />;');
    expect(css(page)).toMatch(/^\.root \{\n[\s\S]*\}\n$/);
  });

  it.each([
    ['로그인 화면', 'Page1'],
    ['404 page', 'Page404Page'],
    ['  ', 'Page1'],
    ['my-dashboard_v2', 'MyDashboardV2'],
    ['login', 'Login'],
  ])('names the page %j as %s', async (name, expected) => {
    const page = await generate(pageDoc([], [], { name }));
    expect(page.name).toBe(expected);
    expect(view(page)).toContain(`export function ${expected}View(props: ${expected}ViewProps)`);
  });

  it('numbers an all-Hangul page by its position among the sorted page ids', async () => {
    const doc = pageDoc([], [], { name: '설정' });
    doc.pages['a0'] = { id: 'a0', name: 'First', route: '/a', root: 'r0' };
    doc.nodes['r0'] = node('r0');
    expect((await generate(doc)).name).toBe('Page2');
  });

  it('produces the same bytes on every run', async () => {
    const doc = pageDoc(
      ['t', 'b'],
      [
        text('t', 'Hi', { style: RED }),
        pack('b', 'Button', { events: { onClick: 'onGo', onFocus: 'x' }, style: { width: 10 } }),
      ],
    );
    const first = await generate(doc);
    const second = await generate(JSON.parse(JSON.stringify(doc)) as CanvasDocument);
    expect(second.files).toEqual(first.files);
  });
});

describe('generatePage: nodes', () => {
  it('turns frames into div or their allowed tag', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b', 'c'],
        [node('a', { tag: 'section' }), node('b', { tag: 'marquee' }), node('c')],
      ),
    );
    expect(out).toContain('<section className={styles.frame1} />');
    expect(out).toContain('<div className={styles.frame2} />');
    expect(out).toContain('<div className={styles.frame3} />');
  });

  it('turns text into its tag (p by default) with the text', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b', 'c'],
        [text('a', 'Hello'), text('b', 'Title', { tag: 'h1' }), text('c', '')],
      ),
    );
    expect(out).toContain('<p>Hello</p>');
    expect(out).toContain('<h1>Title</h1>');
    expect(out).toContain('<p />');
  });

  it('turns elements into their tag or div, and gives void tags no children', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b', 'c'],
        [
          node('a', { kind: 'element', tag: 'nav', layout: NONE, children: ['a1'] }),
          node('b', { kind: 'element', tag: 'hr', layout: NONE, children: ['b1'] }),
          text('c', 'gone', { tag: 'br' }),
          text('a1', 'in nav'),
          text('b1', 'never drawn'),
        ],
      ),
    );
    expect(out).toContain('<nav>\n        <p>in nav</p>\n      </nav>');
    expect(out).toContain('<hr />');
    expect(out).toContain('<br />');
    expect(out).not.toContain('never drawn');
    expect(out).not.toContain('gone');
  });

  it('turns images into <img> with src and alt, leaving out an empty src', async () => {
    const out = await viewOf(
      pageDoc(
        ['a', 'b', 'c'],
        [
          node('a', { kind: 'image', layout: NONE, props: { src: '/cat.png', alt: 'A cat' } }),
          node('b', { kind: 'image', layout: NONE, props: { src: '', alt: 3 } }),
          node('c', { kind: 'image', layout: NONE, props: { src: { bind: 'photo.url' } } }),
        ],
      ),
    );
    expect(out).toContain('<img src="/cat.png" alt="A cat" />');
    expect(out).toContain('<img alt="" />');
    expect(out).toContain('<img src={props.photo.url} alt="" />');
  });

  it('writes a code island as a comment', async () => {
    const out = await viewOf(pageDoc(['x'], [node('x', { kind: 'code-island', layout: NONE })]));
    expect(out).toContain('{/* code-island: x */}');
  });

  it('imports a local instance from its own file, inside a div with its style', async () => {
    const doc = pageDoc(
      ['i1', 'i2'],
      [
        node('i1', {
          kind: 'instance',
          layout: NONE,
          component: { source: 'local', id: 'c1' },
          style: { width: 10 },
        }),
        node('i2', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'c1' } }),
        node('cr', { kind: 'text', text: 'Row', layout: NONE, style: RED }),
      ],
      { components: { c1: { id: 'c1', name: 'UserRow', root: 'cr', props: [] } } },
    );
    const page = await generate(doc);
    expect(view(page)).toContain("import { UserRow } from '@/components/UserRow/UserRow';");
    expect(view(page)).toContain(
      [
        '      <div className={styles.userRow1}>',
        '        <UserRow />',
        '      </div>',
        '      <div>',
        '        <UserRow />',
        '      </div>',
      ].join('\n'),
    );
    // The component's own node is in its own CSS Module, not the page's.
    expect(css(page)).not.toContain('color');
    expect(page.files.map((f) => f.path).slice(4)).toEqual([
      'src/components/UserRow/UserRow.tsx',
      'src/components/UserRow/UserRow.module.css',
      'src/components/UserRow/UserRow.module.css.d.ts',
    ]);
  });

  it('rejects a local component whose name is not PascalCase (it becomes a path)', async () => {
    const doc = pageDoc(
      ['i1'],
      [
        node('i1', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'c1' } }),
        text('cr', 'Card'),
      ],
      { components: { c1: { id: 'c1', name: '../3D Card', root: 'cr', props: [] } } },
    );
    const error = await failure(doc);
    expect(error.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(error.nodeId).toBe('i1');
  });

  it('leaves out hidden nodes and their CSS', async () => {
    const page = await generate(
      pageDoc(
        ['a', 'b'],
        [
          node('a', { meta: { hidden: true }, children: ['a1'] }),
          text('a1', 'inside', { style: RED }),
          text('b', 'shown'),
        ],
      ),
    );
    expect(view(page)).not.toContain('inside');
    expect(view(page)).toContain('<p>shown</p>');
    expect(css(page)).not.toContain('#f00');
    expect(css(page)).not.toContain('frame1');
  });

  it('draws a hidden root as an empty <main>', async () => {
    const out = await viewOf(
      pageDoc(['a'], [text('a', 'x')], { root: { meta: { hidden: true } } }),
    );
    expect(out).toContain('return <main />;');
  });

  it('puts a root that is not a frame, element or text inside <main>', async () => {
    const doc = pageDoc([], [], { root: { kind: 'image', layout: NONE, props: { alt: 'x' } } });
    expect(await viewOf(doc)).toContain('<main>\n      <img alt="x" />\n    </main>');
  });

  it('draws a text root as <main> holding the text', async () => {
    const doc = pageDoc([], [], { root: { kind: 'text', text: 'Only', layout: NONE } });
    expect(await viewOf(doc)).toContain('return <main>Only</main>;');
  });
});

describe('generatePage: text', () => {
  it.each([
    ['<script>alert(1)</script>', `{'<script>alert(1)</script>'}`],
    ['{x}', `{'{x}'}`],
    [' padded ', `{' padded '}`],
    ['two\nlines', `{'two\\nlines'}`],
    ['tab\there', `{'tab\\there'}`],
    ['a &amp; b', `{'a &amp; b'}`],
    ['a{b', `{'a{b'}`],
    ['a}b', `{'a}b'}`],
    ['a  b', `{'a  b'}`],
    ['a b', '<p>a b</p>'],
    ['it\'s "fine"', `<p>it's "fine"</p>`],
    ['한글 그대로', '<p>한글 그대로</p>'],
  ])('writes %j safely', async (value, expected) => {
    expect(await viewOf(pageDoc(['t'], [text('t', value)]))).toContain(expected);
  });

  it('keeps Hangul unescaped inside string literals', async () => {
    const out = await viewOf(pageDoc(['t'], [text('t', ' 안녕 ')]));
    expect(out).toContain(`{' 안녕 '}`);
    expect(out).not.toContain('\\u');
  });
});

describe('generatePage: props', () => {
  const button = async (props: Record<string, unknown>, extra = {}): Promise<string> =>
    viewOf(pageDoc(['b'], [pack('b', 'Button', { props, ...extra })], extra));

  it('writes each fixed value kind', async () => {
    const out = await button({
      label: 'Say "hi" & bye',
      variant: 'ghost',
      disabled: true,
      count: -2.5,
    });
    expect(out).toContain(`label={'Say "hi" & bye'}`);
    expect(out).toContain('variant="ghost"');
    expect(out).toMatch(/\sdisabled\s/);
    expect(out).toContain('count={-2.5}');
  });

  it('puts a string with a line break or separator in braces', async () => {
    const out = await button({ label: 'line 1\nline 2', variant: 'a b' });
    expect(out).toContain(`label={'line 1\\nline 2'}`);
    expect(out).toContain(`variant={'a\\u2028b'}`);
  });

  it('leaves out false, undeclared props and the className prop', async () => {
    const out = await button({ disabled: false, label: 'x', unknown: 'y', className: 'z' });
    expect(out).toContain('<Button label="x" />');
  });

  it('writes arrays, objects and null as literals', async () => {
    const out = await viewOf(
      pageDoc(
        ['c'],
        [
          pack('c', 'Chart', {
            props: {
              series: [1, 'a', null, { 'x-y': true }], // An own __proto__ key, as JSON.parse makes it.
              options: JSON.parse('{"__proto__":null}') as unknown,
            },
          }),
        ],
      ),
    );
    expect(out).toContain(`series={[1, 'a', null, { 'x-y': true }]}`);
    expect(out).toContain(`options={{ ['__proto__']: null }}`);
  });

  it('writes a token as its value and leaves out a missing token', async () => {
    const tokens = {
      'text.cta': { type: 'string', value: 'Go' },
      'size.n': { type: 'number', value: 4, unit: 'none' },
    } as const;
    const out = await button(
      { label: { token: 'text.cta' }, count: { token: 'size.n' }, variant: { token: 'nope' } },
      { tokens },
    );
    expect(out).toContain('<Button label="Go" count={4} />');
  });

  it('writes a binding as props.<path> and adds its top name to the interface', async () => {
    const out = await button({ label: { bind: 'user.name' }, count: { bind: 'total' } });
    expect(out).toContain('<Button label={props.user.name} count={props.total} />');
    expect(out).toContain('  total: number;\n  user: { name: string };\n');
  });

  it('wires events to props handlers and declares them, sorted', async () => {
    const doc = pageDoc(
      ['b', 't'],
      [
        pack('b', 'Button', { events: { onClick: 'onCreate', onHover: 'onIgnored' } }),
        text('t', 'x', { events: { onMouseEnter: 'onPeek', click: 'onIgnored2' } }),
      ],
    );
    const out = await viewOf(doc);
    expect(out).toContain('<Button onClick={props.onCreate} />');
    expect(out).toContain('<p onMouseEnter={props.onPeek}>x</p>');
    expect(out).toContain(
      '  onCreate?: () => void;\n  onPeek?: (event: SyntheticEvent<HTMLElement>) => void;\n}',
    );
    expect(out).toContain("import type { SyntheticEvent } from 'react';");
    expect(out).not.toContain('onIgnored');
  });

  it('gives a page without bindings or events an empty interface and no comment', async () => {
    const out = await button({ label: 'x' });
    expect(out).toContain('export interface HomeViewProps {}');
    expect(out).not.toContain('T2.3');
  });
});

describe('generatePage: style targets', () => {
  it('puts className on a className-target component', async () => {
    const out = await viewOf(pageDoc(['b'], [pack('b', 'Button', { style: { width: 10 } })]));
    expect(out).toContain('<Button className={styles.button1} />');
  });

  it('wraps style, sx and wrapper targets in a div carrying the class', async () => {
    const out = await viewOf(
      pageDoc(
        ['c', 'g'],
        [pack('c', 'Chart', { style: { width: 10 } }), pack('g', 'Grid', { style: { width: 20 } })],
      ),
    );
    expect(out).toContain('<div className={styles.chart1}>\n        <Chart />\n      </div>');
    expect(out).toContain('<div className={styles.grid1}>\n        <DataGrid />\n      </div>');
  });

  it('leaves out the children prop when the node has children, even all hidden', async () => {
    const label = manifest({
      name: 'Label',
      canHaveChildren: true,
      props: { children: { type: 'text' } },
    });
    const registry = testRegistry([{ id: 'labels', manifests: [label] }]);
    const hiddenChild = pageDoc(
      ['l'],
      [
        pack('l', 'Label', { props: { children: 'Hi' }, children: ['h'] }, 'labels'),
        text('h', 'hidden', { meta: { hidden: true } }),
      ],
    );
    const out = await viewOf(hiddenChild, registry);
    expect(out).toContain('<Label />');
    expect(out).not.toContain('Hi');
    const noChild = pageDoc(['l'], [pack('l', 'Label', { props: { children: 'Hi' } }, 'labels')]);
    expect(await viewOf(noChild, registry)).toContain('<Label children="Hi" />');
  });

  it('draws children only for components that can have them', async () => {
    const out = await viewOf(
      pageDoc(
        ['c', 'b'],
        [
          pack('c', 'Card', { children: ['c1'], props: { title: 'T' } }),
          pack('b', 'Button', { children: ['b1'] }),
          text('c1', 'in card'),
          text('b1', 'not drawn'),
        ],
      ),
    );
    expect(out).toContain('<Card title="T">\n        <p>in card</p>\n      </Card>');
    expect(out).not.toContain('not drawn');
  });
});

describe('generatePage: imports', () => {
  it('imports each component once, sorted by path, one line per path', async () => {
    const registry = testRegistry([
      {
        id: 'two',
        manifests: [
          manifest({ name: 'Zeta', importPath: '@/kit' }),
          manifest({ name: 'Alpha', importPath: '@/kit' }),
        ],
      },
    ]);
    const out = await viewOf(
      pageDoc(
        ['z', 'b1', 'a', 'b2'],
        [
          pack('z', 'Zeta', {}, 'two'),
          pack('b1', 'Button'),
          pack('a', 'Alpha', {}, 'two'),
          pack('b2', 'Button'),
        ],
      ),
      registry,
    );
    expect(out.split('\n\n')[0]).toBe(
      [
        "import styles from './Home.module.css';",
        "import { Button } from '@/design/components/Button';",
        "import { Alpha, Zeta } from '@/kit';",
      ].join('\n'),
    );
  });

  it('aliases a second component with the same export name, and its JSX tag', async () => {
    const registry = testRegistry([
      { id: 'mui', manifests: [manifest({ name: 'Button', importPath: '@mui/material' })] },
      { id: 'three', manifests: [manifest({ name: 'Button2', importPath: '@/z' })] },
    ]);
    const out = await viewOf(
      pageDoc(
        ['m', 'b', 'z'],
        [pack('m', 'Button', {}, 'mui'), pack('b', 'Button'), pack('z', 'Button2', {}, 'three')],
      ),
      registry,
    );
    expect(out).toContain("import { Button } from '@/design/components/Button';");
    expect(out).toContain("import { Button2 } from '@/z';");
    expect(out).toContain("import { Button as Button3 } from '@mui/material';");
    expect(out).toContain('<Button3 />\n      <Button />\n      <Button2 />');
  });

  it('aliases a lowercase export name so JSX does not read it as an HTML tag', async () => {
    const out = await viewOf(pageDoc(['b'], [pack('b', 'Badge')]));
    expect(out).toContain("import { badge as Badge2 } from '@/design/components/Badge';");
    expect(out).toContain('<Badge2 />');
  });

  it('rejects a page whose View name is an imported component name', async () => {
    const registry = testRegistry([
      { id: 'x', manifests: [manifest({ name: 'Thing', exportName: 'HomeView' })] },
    ]);
    const error = await failure(pageDoc(['t'], [pack('t', 'Thing', {}, 'x')]), registry);
    expect(error.code).toBe('INVALID_PAGE_NAME');
    expect(error.nodeId).toBe('t');
  });

  it('rejects a page whose ViewProps name is an imported component name', async () => {
    const registry = testRegistry([
      { id: 'x', manifests: [manifest({ name: 'Thing', exportName: 'HomeViewProps' })] },
    ]);
    const error = await failure(pageDoc(['t'], [pack('t', 'Thing', {}, 'x')]), registry);
    expect(error.code).toBe('INVALID_PAGE_NAME');
    expect(error.message).toContain('HomeViewProps');
  });
});

describe('generatePage: class names (T2.2)', () => {
  it('uses meta.name in camelCase, then <kind><n> per kind', async () => {
    const page = await generate(
      pageDoc(
        ['a', 'b', 'c', 'd', 'e'],
        [
          node('a', { meta: { name: 'Hero Section' } }),
          node('b'),
          text('c', 'x', { style: RED }),
          node('d', { meta: { name: '헤더' } }),
          node('e', {
            kind: 'element',
            tag: 'h2',
            layout: NONE,
            style: RED,
            meta: { name: '9th' },
          }),
        ],
      ),
    );
    expect(view(page)).toContain('className={styles.heroSection}');
    expect(view(page)).toContain('className={styles.frame1}');
    expect(view(page)).toContain('className={styles.text1}');
    expect(view(page)).toContain('className={styles.frame2}');
    expect(view(page)).toContain('className={styles.h21}');
    expect(css(page).match(/^\.\w+ \{/gm)).toEqual([
      '.root {',
      '.heroSection {',
      '.frame1 {',
      '.text1 {',
      '.frame2 {',
      '.h21 {',
    ]);
  });

  it('adds _2, _3 to a name already taken', async () => {
    const page = await generate(
      pageDoc(
        ['a', 'b', 'c', 'd'],
        [
          node('a', { meta: { name: 'card' } }),
          node('b', { meta: { name: 'Card' } }),
          node('c', { meta: { name: 'frame1' } }),
          node('d'),
        ],
      ),
    );
    const classes = [...view(page).matchAll(/styles\.(\w+)/g)].map((m) => m[1]);
    expect(classes).toEqual(['root', 'card', 'card_2', 'frame1', 'frame1_2']);
    expect(css(page)).toContain('.card_2 {');
  });

  it('gives a node without CSS no class and uses up no number', async () => {
    const out = await viewOf(
      pageDoc(['a', 'b'], [text('a', 'plain'), text('b', 'red', { style: RED })]),
    );
    expect(out).toContain('<p>plain</p>');
    expect(out).toContain('<p className={styles.text1}>red</p>');
  });

  it('writes states and breakpoints with the class name', async () => {
    const page = await generate(
      pageDoc(
        ['b'],
        [pack('b', 'Button', { states: { hover: RED }, responsive: { mobile: { width: 10 } } })],
      ),
    );
    expect(css(page)).toContain('.button1:hover {');
    expect(css(page)).toContain('@media (max-width: 767px) {\n  .button1 {');
  });

  it('writes a mobile column layout inside the mobile @media rule', async () => {
    const stack = {
      mode: 'stack',
      direction: 'row',
      gap: 8,
      align: 'start',
      justify: 'start',
      wrap: false,
    } as const;
    const page = await generate(
      pageDoc(
        ['row'],
        [
          node('row', {
            meta: { name: 'Row' },
            layout: stack,
            responsiveLayout: { mobile: { ...stack, direction: 'column' } },
            children: ['a'],
          }),
          text('a', 'x', { style: { width: 'fill' } }),
        ],
      ),
    );
    expect(css(page)).toContain('.row {\n  display: flex;\n  flex-direction: row;');
    expect(css(page)).toContain(
      '@media (max-width: 767px) {\n  .row {\n    flex-direction: column;\n  }\n}',
    );
    expect(css(page)).toContain(
      '@media (max-width: 767px) {\n  .text1 {\n    flex: 0 1 auto;\n    align-self: stretch;\n    min-width: auto;\n  }\n}',
    );
  });

  it('writes no @media rule for a breakpoint layout equal to the one below', async () => {
    const stack = {
      mode: 'stack',
      direction: 'row',
      gap: 8,
      align: 'start',
      justify: 'start',
      wrap: false,
    } as const;
    const page = await generate(
      pageDoc(
        ['row'],
        [
          node('row', {
            meta: { name: 'Row' },
            layout: stack,
            responsiveLayout: { mobile: { ...stack } },
          }),
        ],
      ),
    );
    expect(css(page)).not.toContain('@media');
  });
});

describe('generatePage: CSS Module types', () => {
  it('declares exactly the classes the CSS defines and the view uses, sorted', async () => {
    const page = await generate(
      pageDoc(
        ['a', 'b', 'c', 'd'],
        [
          node('a', { meta: { name: 'Zeta' } }),
          text('b', 'x', { style: RED }),
          pack('c', 'Chart', { style: { width: 10 } }),
          text('d', 'plain'),
        ],
      ),
    );
    const fromView = new Set([...view(page).matchAll(/styles\.(\w+)/g)].map((m) => m[1]));
    const fromCss = new Set([...css(page).matchAll(/^\.(\w+) \{/gm)].map((m) => m[1]));
    const keys = [...dts(page).matchAll(/readonly (\w+): string;/g)].map((m) => m[1]);
    expect(keys).toEqual(['chart1', 'root', 'text1', 'zeta']);
    expect(new Set(keys)).toEqual(fromCss);
    expect(new Set(keys)).toEqual(fromView);
    expect(dts(page)).toMatch(/^declare const styles: \{\n[\s\S]*\};\nexport default styles;\n$/);
  });
});

describe('generatePage: developer file examples (T2.6)', () => {
  /** `Field`, whose props all have defaults, and `Plain`, whose props have none. */
  const registry = () =>
    testRegistry([
      {
        id: 'defaults',
        manifests: [
          manifest({
            name: 'Field',
            props: {
              title: { type: 'text', default: '제목' },
              size: { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md' },
              rows: { type: 'number', default: -2 },
              open: { type: 'boolean', default: true },
              items: { type: 'data', shape: 'array' },
            },
          }),
          manifest({
            name: 'Plain',
            props: {
              title: { type: 'text' },
              size: { type: 'enum', options: ['sm', 'md'] },
            },
          }),
        ],
      },
    ]);
  const developerOf = async (nodes: CanvasNode[]): Promise<string> =>
    (
      await generate(
        pageDoc(
          nodes.map((n) => n.id),
          nodes,
        ),
        registry(),
      )
    ).files[3]?.content ?? '';
  const field = (id: string, props: Record<string, unknown>, name = 'Field') =>
    pack(id, name, { props }, 'defaults');

  it('gives a bound prop its manifest default, as the canvas shows it', async () => {
    const out = await developerOf([
      field('f', {
        title: { bind: 'user.name' },
        size: { bind: 'size' },
        rows: { bind: 'rows' },
        open: { bind: 'open' },
      }),
    ]);
    expect(out).toContain("const user: HomeViewProps['user'] = { name: '제목' };");
    expect(out).toContain("const size: HomeViewProps['size'] = 'md';");
    expect(out).toContain("const rows: HomeViewProps['rows'] = -2;");
    expect(out).toContain("const open: HomeViewProps['open'] = true;");
  });

  it('keeps the empty value when the prop has no default or its default is not of the binding type', async () => {
    const out = await developerOf([
      // `title` is also Plain's enum without a default: '제목' is not one of its options.
      field('f', { title: { bind: 'label' }, items: { bind: 'items' } }),
      field('p', { size: { bind: 'label' }, title: { bind: 'note' } }, 'Plain'),
    ]);
    expect(out).toContain("const label: HomeViewProps['label'] = 'sm';");
    expect(out).toContain("const note: HomeViewProps['note'] = '';");
    expect(out).toContain("const items: HomeViewProps['items'] = [];");
  });

  it('takes the first use in tree order that has a fitting default', async () => {
    const out = await developerOf([
      field('p', { title: { bind: 'title' } }, 'Plain'),
      field('f', { title: { bind: 'title' } }),
    ]);
    expect(out).toContain("const title: HomeViewProps['title'] = '제목';");
  });

  it('still rejects a binding used as two types that do not fit, defaults or not', async () => {
    const doc = pageDoc(['f'], [field('f', { title: { bind: 'x' }, open: { bind: 'x' } })]);
    const error: unknown = await generate(doc, registry()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('BIND_TYPE_CONFLICT');
  });
});

describe('generatePage: errors', () => {
  it('rejects an unknown page', async () => {
    const error: unknown = await generatePage(pageDoc([], []), 'nope', {
      registry: testRegistry(),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('PAGE_NOT_FOUND');
    expect((error as CodegenError).nodeId).toBeUndefined();
  });

  it('names the node that uses an unregistered component', async () => {
    const error = await failure(pageDoc(['x'], [pack('x', 'Missing')]));
    expect(error.code).toBe('COMPONENT_NOT_FOUND');
    expect(error.nodeId).toBe('x');
    expect(error.message).toContain('test-pack/Missing');
  });

  it('names the node that uses a missing local component', async () => {
    const doc = pageDoc(
      ['x'],
      [node('x', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'gone' } })],
    );
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_NOT_FOUND');
    expect(error.nodeId).toBe('x');
  });

  it('rejects a local component that contains itself', async () => {
    const doc = pageDoc(
      ['i'],
      [
        node('i', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'c' } }),
        node('cr', { children: ['inner'] }),
        node('inner', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'c' } }),
      ],
      { components: { c: { id: 'c', name: 'Loop', root: 'cr', props: [] } } },
    );
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_CYCLE');
    expect(error.nodeId).toBe('inner');
  });

  it.each(['user-name', 'user..name', '', 'class', '1st'])(
    'rejects the binding path %j',
    async (path) => {
      const error = await failure(
        pageDoc(['b'], [pack('b', 'Button', { props: { label: { bind: path } } })]),
      );
      expect(error.code).toBe('INVALID_BINDING');
      expect(error.nodeId).toBe('b');
    },
  );

  it('rejects a binding and a handler with the same name', async () => {
    const doc = pageDoc(
      ['a', 'b'],
      [
        pack('a', 'Button', { events: { onClick: 'go' } }),
        pack('b', 'Button', { props: { label: { bind: 'go.label' } } }),
      ],
    );
    const error = await failure(doc);
    expect(error.code).toBe('INVALID_BINDING');
    expect(error.nodeId).toBe('b');
  });

  it('wraps a style error with the node id', async () => {
    const doc = pageDoc(['t'], [text('t', 'x', { style: { color: { bind: 'theme.color' } } })]);
    const error = await failure(doc);
    expect(error.code).toBe('STYLE_ERROR');
    expect(error.nodeId).toBe('t');
    expect(error.message).toContain('BIND_IN_STYLE');
  });

  it('reports a missing child as a style error on that id', async () => {
    const error = await failure(pageDoc(['ghost'], []));
    expect(error.code).toBe('STYLE_ERROR');
    expect(error.nodeId).toBe('ghost');
  });
});
