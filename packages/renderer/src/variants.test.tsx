// @vitest-environment jsdom
// Component variants on the canvas: each instance's chosen options become
// `.lc-<instance> .lc-<node>` rules; the original draws its base style.
import type { CanvasDocument, CanvasNode, ComponentDef } from '@linkly/ir';
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCssCache } from './css';
import { documentOf, node, renderCanvas } from './test-helpers';

afterEach(cleanup);

const local = (id: string) => ({ source: 'local', id }) as const;

const tag: ComponentDef = {
  id: 'tag',
  name: 'Tag',
  root: 't-root',
  props: [],
  variants: [
    { name: 'size', options: ['sm', 'lg'], default: 'sm' },
    { name: 'tone', options: ['light', 'dark'], default: 'light' },
  ],
};

/** Instances big (size lg, tone dark) and plain (no values) of Tag. */
const tagDoc = (def: ComponentDef = tag): CanvasDocument =>
  documentOf(
    [
      node('root', { children: ['big', 'plain'] }),
      node('big', {
        kind: 'instance',
        component: local('tag'),
        props: { size: 'lg', tone: 'dark' },
      }),
      node('plain', { kind: 'instance', component: local('tag') }),
      node('t-root', {
        style: { background: 'rgb(255, 255, 255)', paddingTop: 2 },
        variantStyles: {
          size: { lg: { paddingTop: 20 } },
          tone: { dark: { background: 'rgb(0, 0, 0)' } },
        },
        children: ['t-label'],
      }),
      node('t-label', { kind: 'text', text: '태그' }),
    ],
    { components: { tag: def } },
  );

const inside = (container: HTMLElement, instance: string, id: string): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-lc-id="${instance}"] .lc-${id}`) as HTMLElement;

describe('variant styles on the canvas', () => {
  it('gives two instances with different options different rules', () => {
    const { view, styleText } = renderCanvas(tagDoc());
    const css = styleText();
    expect(css).toContain('.lc-big .lc-t-root');
    expect(css).not.toContain('.lc-plain .lc-t-root');
    const big = getComputedStyle(inside(view.container, 'big', 't-root'));
    const plain = getComputedStyle(inside(view.container, 'plain', 't-root'));
    expect([big.backgroundColor, big.paddingTop]).toEqual(['rgb(0, 0, 0)', '20px']);
    expect([plain.backgroundColor, plain.paddingTop]).toEqual(['rgb(255, 255, 255)', '2px']);
  });

  it('draws an instance without values with each axis default', () => {
    const lgDefault: ComponentDef = {
      ...tag,
      variants: [{ name: 'size', options: ['sm', 'lg'], default: 'lg' }, ...tag.variants!.slice(1)],
    };
    const { view } = renderCanvas(tagDoc(lgDefault));
    const plain = getComputedStyle(inside(view.container, 'plain', 't-root'));
    expect([plain.backgroundColor, plain.paddingTop]).toEqual(['rgb(255, 255, 255)', '20px']);
  });

  it('redraws when the instance value or the node variant style changes', () => {
    const { view, apply } = renderCanvas(tagDoc());
    apply([{ t: 'setProps', id: 'plain', patch: { tone: 'dark' } }]);
    expect(getComputedStyle(inside(view.container, 'plain', 't-root')).backgroundColor).toBe(
      'rgb(0, 0, 0)',
    );
    apply([
      {
        t: 'setStyle',
        id: 't-root',
        variant: { axis: 'tone', option: 'dark' },
        patch: { background: 'rgb(1, 2, 3)' },
      },
    ]);
    expect(getComputedStyle(inside(view.container, 'plain', 't-root')).backgroundColor).toBe(
      'rgb(1, 2, 3)',
    );
  });

  it('recomputes the rules when the axis definition changes, and reuses them otherwise', () => {
    const cache = createCssCache();
    const doc = tagDoc();
    const first = cache.build(doc, 'root', '');
    expect(cache.build({ ...doc, pages: { ...doc.pages } }, 'root', '').css).toBe(first.css);
    expect(first.css).not.toContain('.lc-plain .lc-t-root');
    const lgDefault: ComponentDef = {
      ...tag,
      variants: [{ name: 'size', options: ['sm', 'lg'], default: 'lg' }, ...tag.variants!.slice(1)],
    };
    const changed = cache.build({ ...doc, components: { tag: lgDefault } }, 'root', '').css;
    expect(changed).toContain('.lc-plain .lc-t-root');
    expect(changed).toContain('padding-top: 20px');
  });

  it('draws the original component with its base style only', () => {
    const { css } = createCssCache().build(tagDoc(), 't-root', '');
    expect(css).toContain('padding-top: 2px');
    expect(css).not.toContain('padding-top: 20px');
    expect(css).not.toContain('rgb(0, 0, 0)');
  });

  it('adds no rules for a component with axes but no variant styles', () => {
    const doc = tagDoc();
    const bare = { ...(doc.nodes['t-root'] as CanvasNode) };
    delete bare.variantStyles;
    const { css } = createCssCache().build(
      { ...doc, nodes: { ...doc.nodes, 't-root': bare } },
      'root',
      '',
    );
    expect(css).not.toContain('.lc-big .lc-t-root');
  });

  it('reports a variant style that does not compile as the instance error', () => {
    const doc = tagDoc();
    const broken = {
      ...(doc.nodes['t-root'] as CanvasNode),
      variantStyles: { tone: { dark: { background: 'red; color: blue' } } },
    };
    const onNodeError = vi.fn();
    const { styleText } = renderCanvas(
      { ...doc, nodes: { ...doc.nodes, 't-root': broken } },
      { onNodeError },
    );
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'big', error: expect.any(Error) });
    expect(styleText()).not.toContain('.lc-big .lc-t-root');
  });
});
