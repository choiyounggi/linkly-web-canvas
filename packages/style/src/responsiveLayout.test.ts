import type { CanvasDocument, CanvasNode, Layout } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { compileDocumentCss, compileNodeCss } from './compile';
import { StyleError } from './errors';
import { column, docOf, node, row } from './test-helpers';

const FREE: Layout = { mode: 'free' };
const GRID = (columns: string): Layout => ({ mode: 'grid', columns, rowGap: 8, columnGap: 8 });

/** Parent 'p' (page root) with the one child 'a'. */
function family(parent: Partial<CanvasNode>, child: Partial<CanvasNode> = {}): CanvasDocument {
  return docOf([node('p', { layout: row(), ...parent, children: ['a'] }), node('a', child)]);
}

const css = (doc: CanvasDocument, id: string): string => compileNodeCss(doc, id, { className: id });

/** The @media block for `width`, or undefined. */
const media = (text: string, width: number): string | undefined =>
  text.split('\n\n').find((block) => block.startsWith(`@media (max-width: ${width}px)`));

/** Values that are the property's own initial value: present or absent, they compute the same. */
const INITIAL: Record<string, string> = {
  flex: '0 1 auto',
  'align-self': 'auto',
  width: 'auto',
  height: 'auto',
  'min-width': 'auto',
  'min-height': 'auto',
};

/**
 * What a `width`-px viewport applies to `.id` (with `hover`, while hovered),
 * initial values left out. `.id:hover` outranks `.id`, so it goes on top
 * whatever the source order.
 */
function cascade(text: string, id: string, width: number, hover: boolean): Record<string, string> {
  const plain: Record<string, string> = {};
  const hovered: Record<string, string> = {};
  let applies = true;
  let target: Record<string, string> | undefined;
  for (const line of text.split('\n')) {
    const at = /^@media \(max-width: (\d+)px\) \{$/.exec(line);
    const open = /^\s*(\S[^{]*) \{$/.exec(line);
    const decl = /^\s*([a-z-]+): (.*);$/.exec(line);
    if (at) applies = width <= Number(at[1]);
    else if (open)
      target = open[1] === `.${id}` ? plain : open[1] === `.${id}:hover` ? hovered : {};
    else if (decl && target && applies) target[decl[1] as string] = decl[2] as string;
    else if (/^\s*}$/.test(line)) {
      if (target === undefined) applies = true;
      target = undefined;
    }
  }
  const all = hover ? { ...plain, ...hovered } : plain;
  return Object.fromEntries(
    Object.entries(all).filter(([prop, value]) => value !== 'initial' && INITIAL[prop] !== value),
  );
}

describe('breakpoint layouts', () => {
  it('turns a row parent into a column on mobile and re-derives its fill child', () => {
    const doc = family(
      { responsiveLayout: { mobile: column({ align: 'start' }) } },
      { style: { width: 'fill' } },
    );
    expect(media(css(doc, 'p'), 767)).toBe(
      '@media (max-width: 767px) {\n  .p {\n    flex-direction: column;\n    align-items: flex-start;\n  }\n}',
    );
    expect(css(doc, 'a').split('\n\n')[0]).toBe('.a {\n  flex: 1 1 0;\n  min-width: 0;\n}');
    expect(media(css(doc, 'a'), 767)).toBe(
      '@media (max-width: 767px) {\n  .a {\n    flex: 0 1 auto;\n    align-self: stretch;\n    min-width: auto;\n  }\n}',
    );
  });

  it('compiles the same rules for the whole document as node by node', () => {
    const doc = family(
      { responsiveLayout: { mobile: column() } },
      { style: { width: 'fill', height: 'hug' } },
    );
    const whole = compileDocumentCss(doc, { classNameFor: (id) => id });
    expect(whole).toBe([css(doc, 'p'), css(doc, 'a')].join('\n\n'));
    expect(whole).toContain('flex-direction: column;');
  });

  it('redeclares on tablet only when only tablet changes (mobile inherits it)', () => {
    const doc = family({ responsiveLayout: { tablet: column() } }, { style: { width: 'fill' } });
    for (const id of ['p', 'a']) {
      expect(media(css(doc, id), 1023)).toBeDefined();
      expect(media(css(doc, id), 767)).toBeUndefined();
    }
  });

  it('mobile falls back to tablet: a mobile layer is drawn over the tablet one', () => {
    const doc = family({
      layout: row({ gap: 4 }),
      responsiveLayout: { tablet: column({ gap: 4 }), mobile: column({ gap: 12 }) },
    });
    expect(media(css(doc, 'p'), 1023)).toContain('flex-direction: column;');
    expect(media(css(doc, 'p'), 767)).toBe(
      '@media (max-width: 767px) {\n  .p {\n    gap: 12px;\n  }\n}',
    );
  });

  it('stack → free on mobile: the parent becomes a block and the child absolute', () => {
    const doc = family(
      { responsiveLayout: { mobile: FREE } },
      { style: { width: 'fill', x: 10, y: 20 } },
    );
    const parent = media(css(doc, 'p'), 767) ?? '';
    expect(parent).toContain('position: relative;');
    expect(parent).toContain('display: block;');
    expect(parent).toContain('flex-direction: initial;');
    const child = media(css(doc, 'a'), 767) ?? '';
    expect(child).toContain('position: absolute;\n    left: 10px;\n    top: 20px;');
    expect(child).toContain('flex: 0 1 auto;');
    expect(child).toContain('width: 100%;');
  });

  it('free → stack on mobile: the child goes back into the flow', () => {
    const doc = family(
      { layout: FREE, responsiveLayout: { mobile: column() } },
      { style: { x: 10, y: 20, width: 50 } },
    );
    expect(css(doc, 'a').split('\n\n')[0]).toContain('position: absolute;');
    expect(media(css(doc, 'a'), 767)).toBe(
      '@media (max-width: 767px) {\n  .a {\n    position: static;\n    left: auto;\n    top: auto;\n  }\n}',
    );
    expect(media(css(doc, 'p'), 767)).toContain('display: flex;');
  });

  it('a mobile x/y moves a child of a parent that is free only on mobile', () => {
    const doc = family(
      { responsiveLayout: { mobile: FREE } },
      { style: { width: 40 }, responsive: { mobile: { x: 5, y: 6 } } },
    );
    expect(media(css(doc, 'a'), 767)).toContain('left: 5px;\n    top: 6px;');
  });

  it('changes the grid columns on a breakpoint', () => {
    const doc = family({ layout: GRID('1fr 1fr 1fr'), responsiveLayout: { mobile: GRID('1fr') } });
    expect(media(css(doc, 'p'), 767)).toBe(
      '@media (max-width: 767px) {\n  .p {\n    grid-template-columns: 1fr;\n  }\n}',
    );
  });

  it('undoes a hover rule made for the desktop row inside the mobile column', () => {
    const doc = family(
      { responsiveLayout: { mobile: column() } },
      { style: { width: 100 }, states: { hover: { width: 'fill' } } },
    );
    const out = css(doc, 'a');
    expect(out).toContain('.a:hover {\n  flex: 1 1 0;\n  width: auto;\n  min-width: 0;\n}');
    expect(media(out, 767)).toBe(
      '@media (max-width: 767px) {\n  .a:hover {\n    flex: 0 1 auto;\n    align-self: stretch;\n    min-width: auto;\n  }\n}',
    );
  });

  it('grid → stack on mobile: the dropped grid gaps take the stack gap, not initial', () => {
    const doc = family({
      layout: GRID('1fr 1fr'),
      responsiveLayout: { mobile: column({ gap: 12 }) },
    });
    const rule = media(css(doc, 'p'), 767) ?? '';
    expect(rule).toContain('gap: 12px;');
    expect(rule).not.toMatch(/(row|column)-gap: initial/);
    expect(rule).toContain('row-gap: 12px;\n    column-gap: 12px;');
  });

  it('stack → grid on mobile keeps its rule (gap reset before the grid gaps)', () => {
    const doc = family({
      layout: row({ gap: 12 }),
      responsiveLayout: { mobile: GRID('1fr 1fr') },
    });
    expect(media(css(doc, 'p'), 767)).toBe(
      [
        '@media (max-width: 767px) {',
        '  .p {',
        '    display: grid;',
        '    flex-direction: initial;',
        '    gap: initial;',
        '    align-items: initial;',
        '    justify-content: initial;',
        '    flex-wrap: initial;',
        '    grid-template-columns: 1fr 1fr;',
        '    row-gap: 8px;',
        '    column-gap: 8px;',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('row → tablet column → mobile row: mobile hover computes as the desktop row hover', () => {
    const child: Partial<CanvasNode> = {
      style: { width: 100 },
      states: { hover: { width: 'fill' } },
    };
    // align start: a stretch left over from tablet would change the hovered height.
    const start = { align: 'start' } as const;
    const doc = family(
      { layout: row(start), responsiveLayout: { tablet: column(start), mobile: row(start) } },
      child,
    );
    const desktopRow = css(family({ layout: row(start) }, child), 'a');
    const out = css(doc, 'a');
    // Tablet (a column) stretches the fill instead of flexing it.
    expect(cascade(out, 'a', 800, true)).toMatchObject({ 'align-self': 'stretch' });
    expect(cascade(out, 'a', 375, true)).toEqual(cascade(desktopRow, 'a', 1280, true));
    expect(cascade(out, 'a', 375, false)).toEqual(cascade(desktopRow, 'a', 1280, false));
    expect(cascade(out, 'a', 375, true)).toMatchObject({ flex: '1 1 0', 'min-width': '0' });
  });

  it('keeps every breakpoint rule out when no node has breakpoint layouts or styles', () => {
    const doc = family({}, { style: { width: 'fill' }, states: { hover: { width: 50 } } });
    expect(css(doc, 'p')).not.toContain('@media');
    expect(css(doc, 'a')).not.toContain('@media');
  });

  it('reports a bad value in a breakpoint layout as INVALID_VALUE', () => {
    const doc = family({
      responsiveLayout: { mobile: column({ justify: 'around' as 'start' }) },
    });
    expect(() => css(doc, 'p')).toThrow(StyleError);
    expect(() => css(doc, 'p')).toThrow(/p\.layout\.justify/);
  });
});

describe('documents without breakpoint layouts compile exactly as before', () => {
  it('matches the CSS the compiler wrote before breakpoint layouts existed', () => {
    const doc = docOf([
      node('p', { layout: FREE, children: ['a', 'b'] }),
      node('a', {
        layout: row(),
        style: { x: 4, y: 8, width: 'fill' },
        responsive: { tablet: { width: 200 }, mobile: { x: 0 } },
        states: { hover: { width: 'hug' } },
        children: ['c'],
      }),
      node('b', { style: { color: 'red' }, responsive: { mobile: { color: 'blue' } } }),
      node('c', {
        style: { width: 'fill', height: 'hug' },
        responsive: { mobile: { width: 120 } },
        states: { focus: { height: 30 } },
      }),
    ]);
    expect(compileDocumentCss(doc, { classNameFor: (id) => id })).toBe(BEFORE);
  });
});

// Written by the compiler at b41ffb6, before responsiveLayout.
const BEFORE = `.p {
  position: relative;
}

.a {
  position: absolute;
  left: 4px;
  top: 8px;
  width: 100%;
  display: flex;
  flex-direction: row;
  gap: 0px;
  align-items: stretch;
  justify-content: flex-start;
  flex-wrap: nowrap;
}

.a:hover {
  width: fit-content;
}

@media (max-width: 1023px) {
  .a {
    width: 200px;
  }
}

@media (max-width: 767px) {
  .a {
    left: 0px;
  }
}

.c {
  flex: 1 1 0;
  align-self: flex-start;
  min-width: 0;
}

.c:focus-visible {
  align-self: auto;
  height: 30px;
}

@media (max-width: 767px) {
  .c {
    flex: 0 1 auto;
    width: 120px;
    min-width: auto;
  }
}

.b {
  position: absolute;
  left: 0px;
  top: 0px;
  color: red;
}

@media (max-width: 767px) {
  .b {
    color: blue;
  }
}`;
