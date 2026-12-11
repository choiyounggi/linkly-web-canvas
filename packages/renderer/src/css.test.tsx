// @vitest-environment jsdom
import { BASE_CSS, StyleError } from '@linkly/style';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCssCache } from './css';
import { documentOf, node, pack, renderCanvas } from './test-helpers';

// Spy on compileNodeCss while keeping the real implementation.
const compileSpy = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@linkly/style', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@linkly/style')>();
  return {
    ...actual,
    compileNodeCss: (...args: Parameters<typeof actual.compileNodeCss>) => {
      compileSpy.calls.push(args[1]);
      return actual.compileNodeCss(...args);
    },
  };
});

afterEach(cleanup);
beforeEach(() => {
  compileSpy.calls.length = 0;
});

const tree = () =>
  documentOf(
    [
      node('root', { children: ['a', 'b'], style: { paddingTop: 8 } }),
      node('a', { kind: 'text', text: 'a', style: { color: { token: 'color.ink' } } }),
      node('b', { children: ['b1'], style: { width: 'fill' } }),
      node('b1', { kind: 'text', text: 'b1', style: { width: 'fill' } }),
    ],
    { tokens: { 'color.ink': { type: 'color', value: '#111111' } } },
  );

describe('stylesheet', () => {
  it('puts BASE_CSS, extra CSS, tokens, then node rules in tree order into one <style>', () => {
    const { view, styleText } = renderCanvas(tree(), { extraCss: '.kit { color: red; }' });
    expect(view.container.querySelectorAll('style')).toHaveLength(1);
    const css = styleText();
    const order = [
      BASE_CSS.trim(),
      '.kit',
      ':root',
      '--color-ink: #111111',
      '.lc-root',
      '.lc-a',
      '.lc-b',
      '.lc-b1',
    ];
    const positions = order.map((part) => css.indexOf(part));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
    expect(css).toContain('color: var(--color-ink)');
  });

  it('updates the <style> text when a node style changes', () => {
    const { apply, styleText } = renderCanvas(tree());
    // BASE_CSS gives body a background; node a's rule has none yet.
    expect(styleText()).not.toMatch(/\.lc-a \{[^}]*background/);
    apply([{ t: 'setStyle', id: 'a', patch: { background: '#abcdef' } }]);
    expect(styleText()).toMatch(/\.lc-a \{[^}]*background: #abcdef;/);
  });

  it('recompiles only the changed node, and children when the parent layout changes', () => {
    const { apply } = renderCanvas(tree());
    expect(compileSpy.calls).toEqual(['root', 'a', 'b', 'b1']);
    compileSpy.calls.length = 0;
    apply([{ t: 'setStyle', id: 'a', patch: { opacity: 0.5 } }]);
    expect(compileSpy.calls).toEqual(['a']);
    compileSpy.calls.length = 0;
    apply([{ t: 'setLayout', id: 'b', layout: { mode: 'free' } }]);
    expect(compileSpy.calls).toEqual(['b', 'b1']);
  });

  it('recompiles the children when only the parent breakpoint layout changes', () => {
    const { apply, styleText } = renderCanvas(tree());
    compileSpy.calls.length = 0;
    const column = {
      mode: 'stack',
      direction: 'column',
      gap: 0,
      align: 'stretch',
      justify: 'start',
      wrap: false,
    } as const;
    apply([{ t: 'setLayout', id: 'b', bp: 'mobile', layout: { ...column, direction: 'row' } }]);
    expect(compileSpy.calls).toEqual(['b', 'b1']);
    expect(styleText()).toMatch(/@media \(max-width: 767px\) \{\n {2}\.lc-b1 \{\n {4}flex: 1 1 0;/);
    compileSpy.calls.length = 0;
    // Removing a layer that is not there leaves every node object as it was.
    apply([{ t: 'setLayout', id: 'b', bp: 'tablet', layout: null }]);
    expect(compileSpy.calls).toEqual([]);
  });

  it('reuses a child whose parent keeps its breakpoint layouts while its own style changes', () => {
    const { apply } = renderCanvas(tree());
    apply([{ t: 'setLayout', id: 'b', bp: 'mobile', layout: { mode: 'free' } }]);
    compileSpy.calls.length = 0;
    apply([{ t: 'setStyle', id: 'b', patch: { paddingTop: 4 } }]);
    // b is a new object but keeps its responsiveLayout object: b1 is reused.
    expect(compileSpy.calls).toEqual(['b']);
  });

  it('recompiles every node when the tokens change', () => {
    const { apply, styleText } = renderCanvas(tree());
    compileSpy.calls.length = 0;
    apply([{ t: 'setToken', name: 'color.ink', value: { type: 'color', value: '#222222' } }]);
    expect(compileSpy.calls).toEqual(['root', 'a', 'b', 'b1']);
    expect(styleText()).toContain('--color-ink: #222222');
  });

  it('leaves out only the node whose style is invalid and reports it once', () => {
    const onNodeError = vi.fn();
    const doc = tree();
    const { apply, styleText } = renderCanvas(
      {
        ...doc,
        nodes: { ...doc.nodes, a: node('a', { kind: 'text', style: { background: 'red}' } }) },
      },
      { onNodeError },
    );
    expect(styleText()).not.toContain('.lc-a');
    expect(styleText()).toContain('.lc-root');
    expect(styleText()).toContain('.lc-b1');
    expect(onNodeError).toHaveBeenCalledTimes(1);
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'a', error: expect.any(StyleError) });

    apply([{ t: 'setStyle', id: 'b', patch: { opacity: 0.2 } }]);
    expect(onNodeError).toHaveBeenCalledTimes(1);
    apply([{ t: 'setStyle', id: 'a', patch: { background: 'blue' } }]);
    expect(styleText()).toContain('.lc-a');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('leaves out the token CSS and reports nodeId null when the tokens cannot compile', () => {
    const onNodeError = vi.fn();
    const doc = documentOf([node('root')], {
      tokens: { 'Bad Name': { type: 'color', value: '#000000' } },
    });
    const { styleText } = renderCanvas(doc, { onNodeError });
    expect(styleText()).not.toContain(':root');
    expect(styleText()).toContain('box-sizing');
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: null, error: expect.any(StyleError) });
  });

  it('skips node CSS and reports nodeId null once when two token names collide', () => {
    const onNodeError = vi.fn();
    const ids = Array.from({ length: 49 }, (_, i) => `n${i}`);
    const doc = documentOf(
      [
        node('root', { children: ids, style: { paddingTop: 8 } }),
        ...ids.map((id) => node(id, { kind: 'text', text: id, style: { paddingTop: 2 } })),
      ],
      {
        tokens: {
          'a.b': { type: 'color', value: '#000000' },
          'a-b': { type: 'color', value: '#ffffff' },
        },
      },
    );
    const { styleText, apply } = renderCanvas(doc, {
      onNodeError,
      extraCss: '.kit { color: red; }',
    });
    expect(onNodeError).toHaveBeenCalledTimes(1);
    const [[reported]] = onNodeError.mock.calls as [[{ nodeId: unknown; error: StyleError }]];
    expect(reported.nodeId).toBeNull();
    expect(reported.error.code).toBe('TOKEN_NAME_COLLISION');
    expect(compileSpy.calls).toEqual([]);
    expect(styleText()).toContain(BASE_CSS.trim());
    expect(styleText()).toContain('.kit { color: red; }');
    expect(styleText()).not.toContain('.lc-');

    apply([{ t: 'setStyle', id: 'n0', patch: { opacity: 0.5 } }]);
    expect(onNodeError).toHaveBeenCalledTimes(1);
    apply([{ t: 'setToken', name: 'a-b', value: null }]);
    expect(styleText()).toContain('.lc-n48');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('includes a local component subtree once, even when it is used twice', () => {
    const doc = documentOf(
      [
        node('root', { children: ['i1', 'i2'] }),
        node('i1', { kind: 'instance', component: { source: 'local', id: 'c' } }),
        node('i2', { kind: 'instance', component: { source: 'local', id: 'c' } }),
        node('c-root', { style: { paddingTop: 4 } }),
      ],
      { components: { c: { id: 'c', name: 'C', root: 'c-root', props: [] } } },
    );
    const { view, styleText } = renderCanvas(doc);
    expect(view.container.querySelectorAll('.lc-c-root')).toHaveLength(2);
    expect(styleText().match(/\.lc-c-root \{/g)).toHaveLength(1);
  });

  it('skips missing child ids and gives an empty-node document only the base CSS', () => {
    const cache = createCssCache();
    const broken = documentOf([node('root', { layout: { mode: 'none' }, children: ['ghost'] })]);
    expect(cache.build(broken, 'root', '')).toEqual({ css: BASE_CSS, errors: [] });
    expect(cache.build(documentOf([]), 'root', '')).toEqual({ css: BASE_CSS, errors: [] });
  });
});

describe('instance styling', () => {
  it('styles the wrapper div for a wrapper-target component', () => {
    const doc = documentOf([
      node('root', { children: ['w'] }),
      node('w', { kind: 'instance', component: pack('Wrapped'), style: { paddingTop: 12 } }),
    ]);
    const { el, styleText } = renderCanvas(doc);
    expect(el('w')?.className).toBe('lc-w');
    expect(styleText()).toMatch(/\.lc-w \{[^}]*padding-top: 12px;/);
  });
});
