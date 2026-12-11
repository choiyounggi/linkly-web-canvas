import type { CanvasDocument, CanvasNode, Layout, Size, Style } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { BREAKPOINTS, compileDocumentCss, compileNodeCss } from './compile';
import { StyleError } from './errors';
import { column, docOf, loginDocument, node, NONE, row } from './test-helpers';

const TOKENS: CanvasDocument['tokens'] = {
  'color.primary': { type: 'color', value: '#2563eb' },
  'space.4': { type: 'number', value: 16, unit: 'px' },
};

/** CSS of node 'a' as the only child of a parent with `parentLayout` (none = page root). */
function childCss(style: Style, parentLayout?: Layout, extra: Partial<CanvasNode> = {}): string {
  const a = node('a', { style, ...extra });
  const doc =
    parentLayout === undefined
      ? docOf([a], TOKENS)
      : docOf([node('p', { layout: parentLayout, children: ['a'] }), a], TOKENS);
  return compileNodeCss(doc, 'a', { className: 'c' });
}

/** Declaration lines of the first rule, without indentation. */
const decls = (css: string): string[] =>
  css
    .slice(css.indexOf('{') + 1, css.indexOf('}'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

function styleError(fn: () => unknown): StyleError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StyleError) return error;
    throw error;
  }
  throw new Error('expected a StyleError');
}

describe('values', () => {
  it.each<[keyof Style, number, string]>([
    ['paddingTop', 8, 'padding-top: 8px;'],
    ['paddingRight', 8, 'padding-right: 8px;'],
    ['paddingBottom', 8, 'padding-bottom: 8px;'],
    ['paddingLeft', 8, 'padding-left: 8px;'],
    ['borderRadius', 6, 'border-radius: 6px;'],
    ['fontSize', 14, 'font-size: 14px;'],
    ['letterSpacing', -0.5, 'letter-spacing: -0.5px;'],
    ['opacity', 0.5, 'opacity: 0.5;'],
    ['zIndex', 3, 'z-index: 3;'],
    ['fontWeight', 600, 'font-weight: 600;'],
    ['lineHeight', 1.5, 'line-height: 1.5;'],
  ])('%s: %d → %s', (key, value, expected) => {
    expect(decls(childCss({ [key]: value }))).toEqual([expected]);
  });

  it('turns a token into var(--…) wherever a value goes', () => {
    expect(
      decls(childCss({ color: { token: 'color.primary' }, paddingTop: { token: 'space.4' } })),
    ).toEqual(['padding-top: var(--space-4);', 'color: var(--color-primary);']);
  });

  it('writes strings as they are', () => {
    expect(
      decls(
        childCss({
          background: 'linear-gradient(90deg, #fff, #000)',
          fontFamily: '"Inter", sans-serif',
          shadow: '0 1px 2px rgba(0, 0, 0, 0.2)',
        }),
      ),
    ).toEqual([
      'background: linear-gradient(90deg, #fff, #000);',
      'font-family: "Inter", sans-serif;',
      'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);',
    ]);
  });

  it('writes 0 as 0px and opacity 0 as 0', () => {
    expect(decls(childCss({ paddingTop: 0, width: 0 }))).toEqual([
      'width: 0px;',
      'padding-top: 0px;',
    ]);
    expect(decls(childCss({ opacity: 0 }))).toEqual(['opacity: 0;']);
  });

  it('sizes: number → px, percent as is, min/max follow the same rule', () => {
    expect(
      decls(
        childCss({ width: '50%', height: 120, minWidth: 10, maxWidth: '80%', maxHeight: 'fill' }),
      ),
    ).toEqual([
      'width: 50%;',
      'min-width: 10px;',
      'max-width: 80%;',
      'height: 120px;',
      'max-height: 100%;',
    ]);
  });

  it('rejects a token the document does not define', () => {
    const error = styleError(() => childCss({ color: { token: 'color.missing' } }));
    expect(error.code).toBe('TOKEN_NOT_FOUND');
    expect(error.message).toContain('color.missing');
  });

  it('rejects a data binding in a style', () => {
    expect(styleError(() => childCss({ color: { bind: 'user.color' } })).code).toBe(
      'BIND_IN_STYLE',
    );
  });

  it('rejects a non-finite number and a malformed size', () => {
    expect(styleError(() => childCss({ fontSize: Infinity })).code).toBe('INVALID_VALUE');
    expect(styleError(() => childCss({ width: 'abc%' as Size })).code).toBe('INVALID_VALUE');
  });

  it('returns an empty string for an empty style with no layout', () => {
    expect(childCss({})).toBe('');
    expect(childCss({}, column())).toBe('');
  });
});

describe('injection', () => {
  const FORBIDDEN = [';', '{', '}', '<', '>', '\\', '\n', '\r', '/*'];
  const fields: (keyof Style)[] = ['color', 'background', 'fontFamily', 'shadow', 'borderColor'];

  it.each(FORBIDDEN)('rejects %j in every string field', (bad) => {
    for (const field of fields) {
      const error = styleError(() => childCss({ [field]: `red${bad}x` }));
      expect(error.code).toBe('INVALID_VALUE');
    }
  });

  it.each(FORBIDDEN)('rejects %j in grid columns', (bad) => {
    const grid: Layout = { mode: 'grid', columns: `1fr${bad}`, rowGap: 0, columnGap: 0 };
    expect(styleError(() => childCss({}, undefined, { layout: grid })).code).toBe('INVALID_VALUE');
  });

  it('rejects an enum field that carries CSS at runtime', () => {
    const bad = 'solid; background: url(x)' as NonNullable<Style['borderStyle']>;
    expect(styleError(() => childCss({ borderStyle: bad })).code).toBe('INVALID_VALUE');
  });

  it.each(['', '1abc', 'a b', 'a{', 'x:hover', 'a.b'])(
    'rejects class name %j with INVALID_CLASS_NAME',
    (className) => {
      const doc = docOf([node('a', { style: { width: 1 } })]);
      expect(styleError(() => compileNodeCss(doc, 'a', { className })).code).toBe(
        'INVALID_CLASS_NAME',
      );
    },
  );

  it('accepts a slash-free value that only looks unusual', () => {
    expect(decls(childCss({ background: 'url("a.png") center / cover' }))).toEqual([
      'background: url("a.png") center / cover;',
    ]);
  });
});

describe('fill and hug by parent layout', () => {
  const free: Layout = { mode: 'free' };
  const grid: Layout = { mode: 'grid', columns: '1fr 1fr', rowGap: 0, columnGap: 0 };
  const POSITION = ['position: absolute;', 'left: 0px;', 'top: 0px;'];
  const cases: [string, Layout | undefined, 'width' | 'height', 'fill' | 'hug', string[]][] = [
    ['row', row(), 'width', 'fill', ['flex: 1 1 0;', 'min-width: 0;']],
    ['row', row(), 'width', 'hug', ['flex: 0 0 auto;']],
    ['row', row(), 'height', 'fill', ['align-self: stretch;']],
    ['row', row(), 'height', 'hug', ['align-self: flex-start;']],
    ['column', column(), 'width', 'fill', ['align-self: stretch;']],
    ['column', column(), 'width', 'hug', ['align-self: flex-start;']],
    ['column', column(), 'height', 'fill', ['flex: 1 1 0;', 'min-height: 0;']],
    ['column', column(), 'height', 'hug', ['flex: 0 0 auto;']],
    ['grid', grid, 'width', 'fill', ['width: 100%;']],
    ['grid', grid, 'width', 'hug', ['width: fit-content;']],
    ['grid', grid, 'height', 'fill', ['height: 100%;']],
    ['grid', grid, 'height', 'hug', ['height: fit-content;']],
    ['free', free, 'width', 'fill', [...POSITION, 'width: 100%;']],
    ['free', free, 'width', 'hug', [...POSITION, 'width: fit-content;']],
    ['free', free, 'height', 'fill', [...POSITION, 'height: 100%;']],
    ['free', free, 'height', 'hug', [...POSITION, 'height: fit-content;']],
    ['none', NONE, 'width', 'fill', ['width: 100%;']],
    ['none', NONE, 'width', 'hug', ['width: fit-content;']],
    ['none', NONE, 'height', 'fill', ['height: 100%;']],
    ['none', NONE, 'height', 'hug', ['height: fit-content;']],
    ['page root', undefined, 'width', 'fill', ['width: 100%;']],
    ['page root', undefined, 'width', 'hug', ['width: fit-content;']],
    ['page root', undefined, 'height', 'fill', ['height: 100%;']],
    ['page root', undefined, 'height', 'hug', ['height: fit-content;']],
  ];

  it.each(cases)('parent %s: %s %s', (_name, parent, axis, size, expected) => {
    expect(decls(childCss({ [axis]: size }, parent))).toEqual(expected);
  });

  it('lets an explicit min-width win over the min-width: 0 a row fill adds', () => {
    expect(decls(childCss({ width: 'fill', minWidth: 40 }, row()))).toEqual([
      'flex: 1 1 0;',
      'min-width: 40px;',
    ]);
  });

  it('uses fixed sizes as px in a stack', () => {
    expect(decls(childCss({ width: 120, height: 32 }, row()))).toEqual([
      'width: 120px;',
      'height: 32px;',
    ]);
  });
});

describe('container layout', () => {
  it('writes a stack', () => {
    expect(
      decls(
        childCss({}, undefined, {
          layout: row({
            gap: { token: 'space.4' },
            align: 'center',
            justify: 'space-between',
            wrap: true,
          }),
        }),
      ),
    ).toEqual([
      'display: flex;',
      'flex-direction: row;',
      'gap: var(--space-4);',
      'align-items: center;',
      'justify-content: space-between;',
      'flex-wrap: wrap;',
    ]);
  });

  it.each([
    ['start', 'start', 'flex-start', 'flex-start'],
    ['end', 'end', 'flex-end', 'flex-end'],
    ['center', 'center', 'center', 'center'],
    ['stretch', 'space-between', 'stretch', 'space-between'],
  ] as const)('maps align %s / justify %s', (align, justify, items, content) => {
    const out = decls(childCss({}, undefined, { layout: column({ align, justify }) }));
    expect(out).toContain(`align-items: ${items};`);
    expect(out).toContain(`justify-content: ${content};`);
    expect(out).toContain('flex-wrap: nowrap;');
  });

  it('writes a grid', () => {
    const layout: Layout = { mode: 'grid', columns: 'repeat(3, 1fr)', rowGap: 8, columnGap: 0 };
    expect(decls(childCss({}, undefined, { layout }))).toEqual([
      'display: grid;',
      'grid-template-columns: repeat(3, 1fr);',
      'row-gap: 8px;',
      'column-gap: 0px;',
    ]);
  });

  it('makes a free container relative and its children absolute at x/y', () => {
    const doc = docOf([
      node('f', { layout: { mode: 'free' }, children: ['a', 'b'] }),
      node('a', { style: { x: 10, y: -4 } }),
      node('b', { layout: { mode: 'free' } }),
    ]);
    expect(decls(compileNodeCss(doc, 'f', { className: 'f' }))).toEqual(['position: relative;']);
    expect(decls(compileNodeCss(doc, 'a', { className: 'a' }))).toEqual([
      'position: absolute;',
      'left: 10px;',
      'top: -4px;',
    ]);
    // A free container inside a free parent stays absolute (still a containing block).
    expect(decls(compileNodeCss(doc, 'b', { className: 'b' }))).toEqual([
      'position: absolute;',
      'left: 0px;',
      'top: 0px;',
    ]);
  });

  it('ignores x/y when the parent is not free', () => {
    expect(childCss({ x: 10, y: 10 }, row())).toBe('');
  });

  it('rejects a bind or a missing token in a layout gap', () => {
    expect(
      styleError(() => childCss({}, undefined, { layout: column({ gap: { bind: 'x' } }) })).code,
    ).toBe('BIND_IN_STYLE');
    expect(
      styleError(() => childCss({}, undefined, { layout: column({ gap: { token: 'nope' } }) }))
        .code,
    ).toBe('TOKEN_NOT_FOUND');
  });
});

describe('border', () => {
  it('adds border-style: solid when only a width is given', () => {
    expect(decls(childCss({ borderWidth: 1, borderColor: '#ddd' }))).toEqual([
      'border-width: 1px;',
      'border-style: solid;',
      'border-color: #ddd;',
    ]);
  });

  it('keeps an explicit border style', () => {
    expect(decls(childCss({ borderWidth: 2, borderStyle: 'dashed' }))).toEqual([
      'border-width: 2px;',
      'border-style: dashed;',
    ]);
  });

  it('adds nothing without a border width', () => {
    expect(decls(childCss({ borderStyle: 'none' }))).toEqual(['border-style: none;']);
  });
});

describe('output format', () => {
  it('orders properties position → box → layout → border → background → text → other', () => {
    const style: Style = {
      overflow: 'hidden',
      textAlign: 'center',
      color: '#000',
      borderRadius: 4,
      paddingLeft: 2,
      width: 10,
      zIndex: 1,
    };
    expect(childCss(style, undefined, { layout: column() })).toBe(
      [
        '.c {',
        '  z-index: 1;',
        '  width: 10px;',
        '  padding-left: 2px;',
        '  display: flex;',
        '  flex-direction: column;',
        '  gap: 0px;',
        '  align-items: stretch;',
        '  justify-content: flex-start;',
        '  flex-wrap: nowrap;',
        '  border-radius: 4px;',
        '  color: #000;',
        '  text-align: center;',
        '  overflow: hidden;',
        '}',
      ].join('\n'),
    );
  });
});

describe('states', () => {
  it('uses :hover, :focus-visible, :active and the disabled pair, in that cascade order', () => {
    const css = childCss({ background: '#fff' }, undefined, {
      states: {
        disabled: { opacity: 0.4 },
        active: { background: '#ccc' },
        focus: { borderColor: '#00f' },
        hover: { background: '#eee' },
      },
    });
    expect(css).toBe(
      [
        '.c {\n  background: #fff;\n}',
        '.c:hover {\n  background: #eee;\n}',
        '.c:focus-visible {\n  border-color: #00f;\n}',
        '.c:active {\n  background: #ccc;\n}',
        '.c:disabled, .c[aria-disabled="true"] {\n  opacity: 0.4;\n}',
      ].join('\n\n'),
    );
  });

  it('writes nothing for an empty state', () => {
    expect(childCss({ color: 'red' }, undefined, { states: { hover: {} } })).toBe(
      '.c {\n  color: red;\n}',
    );
  });

  it('writes a hover background as a :hover rule', () => {
    const css = childCss({ background: '#fff' }, undefined, {
      states: { hover: { background: { token: 'color.primary' } } },
    });
    expect(css).toBe(
      '.c {\n  background: #fff;\n}\n\n.c:hover {\n  background: var(--color-primary);\n}',
    );
  });

  it('drops only the base-equal declarations of a state', () => {
    const css = childCss({ background: '#fff', color: 'black' }, undefined, {
      states: { hover: { background: '#fff', color: 'red' } },
    });
    expect(css).toBe(
      '.c {\n  background: #fff;\n  color: black;\n}\n\n.c:hover {\n  color: red;\n}',
    );
  });

  it('keeps a base-equal value that must win back over an earlier state', () => {
    // Focused and pressed: active comes after focus, so its white must beat focus red.
    const css = childCss({ background: 'white' }, undefined, {
      states: { focus: { background: 'red' }, active: { background: 'white' } },
    });
    expect(css).toBe(
      [
        '.c {\n  background: white;\n}',
        '.c:focus-visible {\n  background: red;\n}',
        '.c:active {\n  background: white;\n}',
      ].join('\n\n'),
    );
  });

  it('drops a base-equal value when the earlier state set it to the base too', () => {
    const css = childCss({ background: 'white' }, undefined, {
      states: { hover: { background: 'white' }, active: { background: 'white' } },
    });
    expect(css).toBe('.c {\n  background: white;\n}');
  });

  it('adds the data-lc-force selector to every state only with forceStateAttribute', () => {
    const a = node('a', {
      style: { width: 200 },
      responsive: { tablet: { width: 'fill' } },
      states: { hover: { opacity: 0.5 }, disabled: { opacity: 0.2 }, focus: { width: 300 } },
    });
    const doc = docOf([node('p', { layout: row(), children: ['a'] }), a], TOKENS);
    const plain = compileNodeCss(doc, 'a', { className: 'c' });
    const forced = compileNodeCss(doc, 'a', { className: 'c', forceStateAttribute: true });
    expect(plain).not.toContain('data-lc-force');
    expect(compileNodeCss(doc, 'a', { className: 'c', forceStateAttribute: false })).toBe(plain);
    expect(forced).toContain('.c:hover, .c[data-lc-force="hover"] {');
    expect(forced).toContain(
      '.c:disabled, .c[aria-disabled="true"], .c[data-lc-force="disabled"] {',
    );
    expect(forced).toContain(
      '  .c:focus-visible, .c[data-lc-force="focus"] {\n    flex: 0 1 auto;',
    );
    // Same rules otherwise.
    expect(forced.replace(/, \.c\[data-lc-force="[a-z]+"\]/g, '')).toBe(plain);
  });

  it('still rejects an invalid class name with forceStateAttribute', () => {
    const doc = docOf([node('a', { states: { hover: { opacity: 0.5 } } })], TOKENS);
    expect(
      styleError(() => compileNodeCss(doc, 'a', { className: '1x', forceStateAttribute: true }))
        .code,
    ).toBe('INVALID_CLASS_NAME');
  });

  it('rejects a bind inside a state', () => {
    expect(
      styleError(() => childCss({}, undefined, { states: { hover: { color: { bind: 'x' } } } }))
        .code,
    ).toBe('BIND_IN_STYLE');
  });
});

describe('responsive', () => {
  it('exports the breakpoints', () => {
    expect(BREAKPOINTS).toEqual({ tablet: 1023, mobile: 767 });
  });

  it('writes base → states → tablet → mobile', () => {
    const css = childCss({ fontSize: 16 }, undefined, {
      responsive: { mobile: { fontSize: 12 }, tablet: { fontSize: 14 } },
      states: { hover: { color: 'red' } },
    });
    expect(css).toBe(
      [
        '.c {\n  font-size: 16px;\n}',
        '.c:hover {\n  color: red;\n}',
        '@media (max-width: 1023px) {\n  .c {\n    font-size: 14px;\n  }\n}',
        '@media (max-width: 767px) {\n  .c {\n    font-size: 12px;\n  }\n}',
      ].join('\n\n'),
    );
  });

  it('writes nothing for an empty breakpoint', () => {
    expect(childCss({ color: 'red' }, undefined, { responsive: { tablet: {} } })).toBe(
      '.c {\n  color: red;\n}',
    );
  });

  it('resets flex when a breakpoint gives a row-fill child a fixed width', () => {
    const css = childCss({ width: 'fill' }, row(), { responsive: { tablet: { width: 200 } } });
    expect(css.split('\n\n')[1]).toBe(
      '@media (max-width: 1023px) {\n  .c {\n    flex: 0 1 auto;\n    width: 200px;\n    min-width: auto;\n  }\n}',
    );
  });

  it('resets width when a breakpoint makes a fixed-width child fill a column', () => {
    const css = childCss({ width: 300 }, column(), { responsive: { mobile: { width: 'fill' } } });
    expect(css.split('\n\n')[1]).toBe(
      '@media (max-width: 767px) {\n  .c {\n    align-self: stretch;\n    width: auto;\n  }\n}',
    );
  });

  it('computes mobile on top of tablet', () => {
    const css = childCss({ width: 100 }, row(), {
      responsive: { tablet: { width: 'fill' }, mobile: { width: 50 } },
    });
    const [, tablet, mobile] = css.split('\n\n');
    expect(tablet).toContain('flex: 1 1 0;');
    expect(tablet).toContain('width: auto;');
    expect(mobile).toBe(
      '@media (max-width: 767px) {\n  .c {\n    flex: 0 1 auto;\n    width: 50px;\n    min-width: auto;\n  }\n}',
    );
  });

  it('keeps a dashed base border when a breakpoint only changes the width', () => {
    const css = childCss({ borderWidth: 1, borderStyle: 'dashed' }, undefined, {
      responsive: { tablet: { borderWidth: 2 } },
    });
    expect(css.split('\n\n')[1]).toBe(
      '@media (max-width: 1023px) {\n  .c {\n    border-width: 2px;\n    border-style: dashed;\n  }\n}',
    );
  });

  it('writes no state rule for a value equal to the base', () => {
    const css = childCss({ background: '#fff' }, undefined, {
      states: { hover: { background: '#fff' } },
    });
    expect(css).toBe('.c {\n  background: #fff;\n}');
  });

  it('writes no base-equal state value inside a breakpoint that leaves that property alone', () => {
    const css = childCss({ background: '#fff' }, undefined, {
      responsive: { tablet: { paddingTop: 4 } },
      states: { hover: { background: '#fff' } },
    });
    expect(css).toBe(
      [
        '.c {\n  background: #fff;\n}',
        '@media (max-width: 1023px) {\n  .c {\n    padding-top: 4px;\n  }\n}',
      ].join('\n\n'),
    );
  });

  it('writes a base-equal state value inside a breakpoint that changes the base', () => {
    // No desktop hover rule, so at tablet hover must restore #fff over blue.
    const css = childCss({ background: '#fff' }, undefined, {
      responsive: { tablet: { background: 'blue' } },
      states: { hover: { background: '#fff' } },
    });
    expect(css).toBe(
      [
        '.c {\n  background: #fff;\n}',
        '@media (max-width: 1023px) {\n  .c {\n    background: blue;\n  }\n\n' +
          '  .c:hover {\n    background: #fff;\n  }\n}',
      ].join('\n\n'),
    );
  });

  it('redoes a state over the breakpoint style when the breakpoint changes what it derives', () => {
    // tablet fill → flex: 1 1 0, which would beat hover width: 300 in a row.
    const css = childCss({ width: 200 }, row(), {
      responsive: { tablet: { width: 'fill' } },
      states: { hover: { width: 300 } },
    });
    expect(css).toBe(
      [
        '.c {\n  width: 200px;\n}',
        '.c:hover {\n  width: 300px;\n}',
        '@media (max-width: 1023px) {\n  .c {\n    flex: 1 1 0;\n    width: auto;\n    min-width: 0;\n  }\n\n' +
          '  .c:hover {\n    flex: 0 1 auto;\n    min-width: auto;\n  }\n}',
      ].join('\n\n'),
    );
  });

  it('writes the state rules after the breakpoint rule, in state order, with the disabled pair', () => {
    const css = childCss({ width: 200 }, row(), {
      responsive: { tablet: { width: 'fill' } },
      states: { disabled: { width: 100 }, hover: { width: 300 } },
    });
    const media = css.slice(css.indexOf('@media'));
    expect(media.indexOf('  .c {')).toBeLessThan(media.indexOf('  .c:hover {'));
    expect(media.indexOf('  .c:hover {')).toBeLessThan(
      media.indexOf('  .c:disabled, .c[aria-disabled="true"] {'),
    );
  });

  it('restates a property an earlier state rule in the same @media set', () => {
    // At tablet, hover sets border-style: dashed; active must restate none or
    // hover + active would show dashed although active comes later.
    const css = childCss({}, undefined, {
      responsive: { tablet: { borderStyle: 'dashed' } },
      states: { hover: { borderWidth: 2 }, active: { borderStyle: 'none' } },
    });
    expect(css.slice(css.indexOf('@media'))).toBe(
      '@media (max-width: 1023px) {\n  .c {\n    border-style: dashed;\n  }\n\n' +
        '  .c:hover {\n    border-style: dashed;\n  }\n\n' +
        '  .c:active {\n    border-style: none;\n  }\n}',
    );
  });

  it('restates at mobile what a tablet state rule set, even when it equals the base state', () => {
    const css = childCss({}, undefined, {
      responsive: { tablet: { borderStyle: 'dashed' }, mobile: { borderStyle: 'solid' } },
      states: { hover: { borderWidth: 2 } },
    });
    const mobile = css.slice(css.indexOf('@media (max-width: 767px)'));
    expect(css).toContain('.c:hover {\n  border-width: 2px;\n  border-style: solid;\n}');
    expect(mobile).toBe(
      '@media (max-width: 767px) {\n  .c {\n    border-style: solid;\n  }\n\n' +
        '  .c:hover {\n    border-style: solid;\n  }\n}',
    );
  });

  it('writes no @media block for an empty breakpoint, even with states', () => {
    const css = childCss({ width: 200 }, row(), {
      responsive: { tablet: {} },
      states: { hover: { width: 300 } },
    });
    expect(css).toBe('.c {\n  width: 200px;\n}\n\n.c:hover {\n  width: 300px;\n}');
  });

  it('rejects a missing token inside a breakpoint', () => {
    expect(
      styleError(() =>
        childCss({}, undefined, { responsive: { mobile: { color: { token: 'nope' } } } }),
      ).code,
    ).toBe('TOKEN_NOT_FOUND');
  });
});

describe('compileNodeCss', () => {
  it('rejects an unknown node id', () => {
    expect(
      styleError(() => compileNodeCss(docOf([node('a')]), 'nope', { className: 'c' })).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('does not find inherited object keys as nodes', () => {
    expect(
      styleError(() => compileNodeCss(docOf([node('a')]), 'constructor', { className: 'c' })).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('compileDocumentCss', () => {
  const classNameFor = (id: string) => `lc-${id}`;

  it('equals the node CSS of every node in tree order', () => {
    const doc = loginDocument();
    const order = [
      'root',
      'card',
      'logo',
      'dot',
      'title',
      'email',
      'password',
      'actions',
      'remember',
      'submit',
    ];
    const expected = order
      .map((id) => compileNodeCss(doc, id, { className: classNameFor(id) }))
      .filter((css) => css !== '')
      .join('\n\n');
    expect(compileDocumentCss(doc, { classNameFor })).toBe(expected);
  });

  it('is deterministic, also across key insertion order', () => {
    const doc = loginDocument();
    const reordered: CanvasDocument = {
      ...doc,
      nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()),
    };
    const first = compileDocumentCss(doc, { classNameFor });
    expect(compileDocumentCss(doc, { classNameFor })).toBe(first);
    expect(compileDocumentCss(reordered, { classNameFor })).toBe(first);
  });

  it('sorts pages, then components, by id', () => {
    const doc: CanvasDocument = {
      schemaVersion: 1,
      pages: {
        p2: { id: 'p2', name: 'B', route: '/b', root: 'b' },
        p1: { id: 'p1', name: 'A', route: '/a', root: 'a' },
      },
      components: { c1: { id: 'c1', name: 'C', root: 'c', props: [] } },
      nodes: {
        c: node('c', { style: { width: 3 } }),
        b: node('b', { style: { width: 2 } }),
        a: node('a', { style: { width: 1 } }),
      },
      tokens: {},
    };
    expect(compileDocumentCss(doc, { classNameFor })).toBe(
      '.lc-a {\n  width: 1px;\n}\n\n.lc-b {\n  width: 2px;\n}\n\n.lc-c {\n  width: 3px;\n}',
    );
  });

  it('returns an empty string for a document without pages', () => {
    const doc: CanvasDocument = {
      schemaVersion: 1,
      pages: {},
      nodes: {},
      components: {},
      tokens: {},
    };
    expect(compileDocumentCss(doc, { classNameFor })).toBe('');
  });

  it('rejects two tokens that become the same CSS variable, naming both', () => {
    const doc = docOf([node('a', { style: { color: { token: 'a.b' } } })], {
      'a.b': { type: 'color', value: 'red' },
      'a-b': { type: 'color', value: 'blue' },
    });
    const error = styleError(() => compileDocumentCss(doc, { classNameFor }));
    expect(error.code).toBe('TOKEN_NAME_COLLISION');
    expect(error.message).toContain('"a.b"');
    expect(error.message).toContain('"a-b"');
  });

  it('rejects colliding token names in compileNodeCss too', () => {
    const doc = docOf([node('a', { style: { color: { token: 'a.b' } } })], {
      'a.b': { type: 'color', value: 'red' },
      'a-b': { type: 'color', value: 'blue' },
    });
    const error = styleError(() => compileNodeCss(doc, 'a', { className: 'lc-a' }));
    expect(error.code).toBe('TOKEN_NAME_COLLISION');
  });

  it('accepts tokens whose CSS variables differ', () => {
    const doc = docOf([node('a', { style: { color: { token: 'a.b' } } })], {
      'a.b': { type: 'color', value: 'red' },
      'a.c': { type: 'color', value: 'blue' },
    });
    expect(compileDocumentCss(doc, { classNameFor })).toBe('.lc-a {\n  color: var(--a-b);\n}');
  });

  it('rejects a child id that is not in the document', () => {
    const doc = docOf([node('a', { children: ['ghost'] })]);
    expect(styleError(() => compileDocumentCss(doc, { classNameFor })).code).toBe('NODE_NOT_FOUND');
  });

  it('compiles a node reached twice once, without looping on a cycle', () => {
    const doc = docOf([
      node('a', { layout: column(), children: ['b'] }),
      node('b', { style: { width: 1 }, children: ['a'] }),
    ]);
    const css = compileDocumentCss(doc, { classNameFor });
    expect(css.match(/\.lc-b \{/g)).toHaveLength(1);
  });

  it('rejects an invalid class name from classNameFor', () => {
    const doc = loginDocument();
    expect(styleError(() => compileDocumentCss(doc, { classNameFor: () => 'a b' })).code).toBe(
      'INVALID_CLASS_NAME',
    );
  });

  it('compiles a 2000-node document within 200 ms', () => {
    const nodes: CanvasNode[] = [node('root', { layout: column({ gap: { token: 'space.4' } }) })];
    for (let r = 0; nodes.length < 2000; r++) {
      const rowId = `row${r}`;
      const rowNode = node(rowId, { layout: row({ gap: 8 }), style: { width: 'fill' } });
      (nodes[0] as CanvasNode).children.push(rowId);
      nodes.push(rowNode);
      for (let i = 0; i < 49 && nodes.length < 2000; i++) {
        const id = `n${r}_${i}`;
        rowNode.children.push(id);
        nodes.push(
          node(id, {
            style: {
              width: 'fill',
              paddingTop: { token: 'space.4' },
              color: { token: 'color.primary' },
            },
            states: { hover: { background: '#eee' } },
            responsive: { mobile: { width: 100 } },
          }),
        );
      }
    }
    const doc = docOf(nodes, TOKENS);
    expect(Object.keys(doc.nodes)).toHaveLength(2000);
    compileDocumentCss(doc, { classNameFor }); // warm-up
    const start = performance.now();
    const css = compileDocumentCss(doc, { classNameFor });
    const ms = performance.now() - start;
    console.info(`compileDocumentCss: 2000 nodes in ${ms.toFixed(1)} ms`);
    expect(css.match(/^\.lc-n\d+_\d+ \{/gm)).toHaveLength(
      nodes.filter((n) => n.id.startsWith('n')).length,
    );
    expect(ms).toBeLessThan(200);
  });
});

describe('login fixture snapshot', () => {
  it('matches the stored CSS', () => {
    const doc = loginDocument();
    expect(compileDocumentCss(doc, { classNameFor: (id) => `lc-${id}` })).toMatchSnapshot();
  });
});
