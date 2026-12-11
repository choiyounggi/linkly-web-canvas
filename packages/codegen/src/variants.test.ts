// Component variants in generated code: the props type per axis, one CSS
// Module class per option combination, the class chosen from the props, and
// instance attributes.
import type { CanvasDocument, CanvasNode, ComponentDef, VariantDef } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { CodegenError, generatePage, type GeneratedPage } from './index';
import { node, pageDoc, STACK, testRegistry, text } from './test-helpers';

const NONE = { mode: 'none' } as const;
const SIZE: VariantDef = { name: 'size', options: ['sm', 'md', 'lg'], default: 'md' };
const TONE: VariantDef = { name: 'tone', options: ['light', 'dark'], default: 'light' };

const chip = (extra: Partial<ComponentDef> = {}): ComponentDef => ({
  id: 'c1',
  name: 'Chip',
  root: 'cr',
  props: [],
  variants: [SIZE],
  ...extra,
});

/**
 * Page p1: instances i_sm (size sm) and i_plain of Chip; Chip's root `cr` is
 * a text with variant styles on size (sm, lg); `rest` are more component nodes.
 */
function chipDoc(
  def: ComponentDef = chip(),
  root: Partial<CanvasNode> = {},
  rest: CanvasNode[] = [],
  instanceProps: Record<string, unknown> = { size: 'sm' },
): CanvasDocument {
  return pageDoc(
    ['i_sm', 'i_plain'],
    [
      node('i_sm', {
        kind: 'instance',
        layout: NONE,
        component: { source: 'local', id: 'c1' },
        props: instanceProps,
      }),
      node('i_plain', { kind: 'instance', layout: NONE, component: { source: 'local', id: 'c1' } }),
      text('cr', 'Chip', {
        style: { color: '#111' },
        variantStyles: { size: { sm: { fontSize: 12 }, lg: { fontSize: 20 } } },
        ...root,
      }),
      ...rest,
    ],
    { components: { c1: def } },
  );
}

const generate = (doc: CanvasDocument) => generatePage(doc, 'p1', { registry: testRegistry() });
/** A generated file without its two header lines. */
const body = (page: GeneratedPage, index: number): string =>
  (page.files[index]?.content ?? '').split('\n').slice(2).join('\n');
const view = (page: GeneratedPage) => body(page, 0);
/** Files 4, 5, 6: the component's tsx, CSS Module and its .d.ts. */
const tsx = (page: GeneratedPage) => body(page, 4);
const css = (page: GeneratedPage) => body(page, 5);
const dts = (page: GeneratedPage) => body(page, 6);

async function failure(doc: CanvasDocument): Promise<CodegenError> {
  const error: unknown = await generate(doc).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

/** The CSS rule for `.cls` (up to its closing brace). */
const rule = (source: string, cls: string): string => {
  const start = source.indexOf(`.${cls} {`);
  return start < 0 ? '' : source.slice(start, source.indexOf('}', start) + 1);
};

describe('one variant axis', () => {
  it('types the axis as an optional union of its options, its default in a JSDoc', async () => {
    const page = await generate(chipDoc());
    expect(tsx(page)).toContain(
      ["  /** 기본값: 'md' */", "  size?: 'sm' | 'md' | 'lg';"].join('\n'),
    );
  });

  it('picks the class with props.<axis> ?? its default, not the first option', async () => {
    const source = tsx(await generate(chipDoc()));
    expect(source).toMatch(
      /\{\s+sm: styles\.root_sm,\s+md: styles\.root_md,\s+lg: styles\.root_lg,\s+\}\[props\.size \?\? 'md'\]/,
    );
    expect(source).not.toContain("props.size ?? 'sm'");
  });

  it('writes one class per option, each with the whole style of that option', async () => {
    const page = await generate(chipDoc());
    const sheet = css(page);
    expect(rule(sheet, 'root_sm')).toContain('font-size: 12px');
    expect(rule(sheet, 'root_md')).not.toContain('font-size');
    expect(rule(sheet, 'root_lg')).toContain('font-size: 20px');
    for (const cls of ['root_sm', 'root_md', 'root_lg']) {
      expect(rule(sheet, cls)).toContain('color: #111');
    }
    expect(sheet).not.toContain('.root {');
    expect(dts(page)).toContain(
      [
        '  readonly root_lg: string;',
        '  readonly root_md: string;',
        '  readonly root_sm: string;',
      ].join('\n'),
    );
  });

  it('keeps states and breakpoints in each class', async () => {
    const page = await generate(
      chipDoc(chip(), {
        states: { hover: { color: '#00f' } },
        responsive: { mobile: { fontSize: 10 } },
      }),
    );
    expect(css(page)).toContain('.root_sm:hover {');
    expect(css(page)).toContain('.root_lg:hover {');
    expect(css(page)).toMatch(/@media[^{]+\{\s+\.root_md \{\s+font-size: 10px;/);
  });

  it('passes the chosen option to an instance and nothing for none', async () => {
    const source = view(await generate(chipDoc()));
    expect(source).toContain('<Chip size="sm" />');
    expect(source).toContain('<Chip />');
  });

  it('leaves out a value the canvas ignores (not an option, in a damaged document)', async () => {
    const source = view(await generate(chipDoc(chip(), {}, [], { size: 'xl' })));
    expect(source).not.toContain('size=');
  });
});

describe('two variant axes', () => {
  const twoAxes = () =>
    chipDoc(
      chip({ variants: [SIZE, TONE] }),
      {
        variantStyles: {
          size: { sm: { fontSize: 12 }, lg: { fontSize: 20 } },
          tone: { dark: { color: '#fff', background: '#000' } },
        },
      },
      [],
      { size: 'lg', tone: 'dark' },
    );

  it('writes one class per combination and indexes by each axis in order', async () => {
    const page = await generate(twoAxes());
    const classes = [...dts(page).matchAll(/readonly (\w+):/g)].map((m) => m[1]);
    expect(classes).toEqual([
      'root_lg_dark',
      'root_lg_light',
      'root_md_dark',
      'root_md_light',
      'root_sm_dark',
      'root_sm_light',
    ]);
    expect(tsx(page)).toContain("}[props.size ?? 'md'][props.tone ?? 'light']");
    expect(rule(css(page), 'root_lg_dark')).toContain('font-size: 20px');
    expect(rule(css(page), 'root_lg_dark')).toContain('color: #fff');
    expect(rule(css(page), 'root_md_light')).toContain('color: #111');
  });

  it('types both axes and passes both values', async () => {
    const page = await generate(twoAxes());
    expect(tsx(page)).toContain("tone?: 'light' | 'dark';");
    expect(view(page)).toContain('<Chip size="lg" tone="dark" />');
  });

  it('only varies a node by the axes it has styles on', async () => {
    const page = await generate(
      chipDoc(chip({ variants: [SIZE, TONE] }), {
        variantStyles: { tone: { dark: { color: '#fff' } } },
      }),
    );
    expect(tsx(page)).toContain("}[props.tone ?? 'light']");
    expect(tsx(page)).not.toContain('props.size');
  });
});

describe('variant edge cases', () => {
  it('gives a combination with no CSS no class (undefined in the table)', async () => {
    const dot = node('dot', {
      kind: 'element',
      tag: 'span',
      layout: NONE,
      variantStyles: { size: { lg: { color: '#f00' } } },
    });
    const page = await generate(
      chipDoc(chip(), { kind: 'frame', layout: STACK, children: ['dot'] }, [dot]),
    );
    expect(tsx(page)).toMatch(/sm: undefined,\s+md: undefined,\s+lg: styles\.span1_lg,/);
    expect(dts(page)).toContain('readonly span1_lg: string;');
    expect(dts(page)).not.toContain('span1_sm');
  });

  it('keeps a plain class for a node without variant styles in a variant component', async () => {
    const plain = text('plain', 'x', { style: { color: '#222' } });
    const page = await generate(
      chipDoc(chip(), { kind: 'frame', layout: STACK, children: ['plain'] }, [plain]),
    );
    expect(tsx(page)).toContain('className={styles.text1}');
  });

  it('rejects an exposed style key a variant also sets, like a state', async () => {
    const def = chip({
      props: [{ name: 'tint', target: { node: 'cr', field: 'style.fontSize' } }],
    });
    const error = await failure(chipDoc(def));
    expect(error.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(error.message).toContain(
      'component Chip prop tint (style.fontSize of node cr) is also set by a variant',
    );
  });

  it('accepts an exposed style key no variant sets', async () => {
    const def = chip({ props: [{ name: 'ink', target: { node: 'cr', field: 'style.color' } }] });
    const source = tsx(await generate(chipDoc(def)));
    expect(source).toContain('ink?: string;');
  });

  it('gives the same bytes for the same document', async () => {
    const first = await generate(chipDoc(chip({ variants: [SIZE, TONE] })));
    const second = await generate(chipDoc(chip({ variants: [SIZE, TONE] })));
    expect(second.files.map((f) => f.content)).toEqual(first.files.map((f) => f.content));
  });
});
