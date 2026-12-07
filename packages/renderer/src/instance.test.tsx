// @vitest-environment jsdom
// Local instances on the canvas: overrides, id-less inner elements, nesting.
import type { ComponentDef } from '@linkly/ir';
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCssCache } from './css';
import { documentOf, node, pack, renderCanvas } from './test-helpers';

afterEach(cleanup);

const local = (id: string) => ({ source: 'local', id }) as const;

const card: ComponentDef = {
  id: 'card',
  name: 'Card',
  root: 'c-root',
  props: [
    { name: 'title', target: { node: 'c-title', field: 'text' } },
    { name: 'bg', target: { node: 'c-root', field: 'style.background' } },
  ],
};

/** Page root with instances a (no overrides) and b (title and bg overridden) of Card. */
const cardDoc = () =>
  documentOf(
    [
      node('root', { children: ['a', 'b'] }),
      node('a', { kind: 'instance', component: local('card') }),
      node('b', {
        kind: 'instance',
        component: local('card'),
        props: { title: '바뀐 제목', bg: 'rgb(255, 0, 0)' },
      }),
      node('c-root', { style: { background: 'rgb(0, 0, 255)' }, children: ['c-title'] }),
      node('c-title', { kind: 'text', text: '제목' }),
    ],
    { components: { card } },
  );

/** The element of component node `id` inside instance `instance`. */
const inside = (container: HTMLElement, instance: string, id: string) =>
  container.querySelector<HTMLElement>(`[data-lc-id="${instance}"] .lc-${id}`);

describe('local instance overrides', () => {
  it('draws each instance with its own text and background', () => {
    const { view } = renderCanvas(cardDoc());
    const c = view.container;
    expect(inside(c, 'a', 'c-title')?.textContent).toBe('제목');
    expect(inside(c, 'b', 'c-title')?.textContent).toBe('바뀐 제목');
    expect(getComputedStyle(inside(c, 'a', 'c-root') as HTMLElement).backgroundColor).toBe(
      'rgb(0, 0, 255)',
    );
    expect(getComputedStyle(inside(c, 'b', 'c-root') as HTMLElement).backgroundColor).toBe(
      'rgb(255, 0, 0)',
    );
  });

  it('puts data-lc-id on the instance only, never on the elements inside it', () => {
    const { view, el } = renderCanvas(cardDoc());
    const ids = [...view.container.querySelectorAll('[data-lc-id]')].map((e) =>
      e.getAttribute('data-lc-id'),
    );
    expect(ids).toEqual(['root', 'a', 'b']);
    expect(el('a')?.className).toBe('lc-a');
    expect(el('a')?.querySelectorAll('[data-lc-id]')).toHaveLength(0);
    expect(el('b')?.querySelectorAll('.lc-c-root, .lc-c-title')).toHaveLength(2);
  });

  it('follows the component where an instance did not override, and only there', () => {
    const { view, apply } = renderCanvas(cardDoc());
    apply([{ t: 'setText', id: 'c-title', text: '새 원본' }]);
    expect(inside(view.container, 'a', 'c-title')?.textContent).toBe('새 원본');
    expect(inside(view.container, 'b', 'c-title')?.textContent).toBe('바뀐 제목');
  });

  it('redraws when the instance props change, and drops an override once removed', () => {
    const { view, apply, styleText } = renderCanvas(cardDoc());
    apply([{ t: 'setProps', id: 'a', patch: { title: '나중 제목' } }]);
    expect(inside(view.container, 'a', 'c-title')?.textContent).toBe('나중 제목');
    apply([{ t: 'setProps', id: 'b', patch: { title: null, bg: null } }]);
    expect(inside(view.container, 'b', 'c-title')?.textContent).toBe('제목');
    expect(styleText()).not.toContain('.lc-b .lc-c-root');
  });

  it('redraws when the component definition changes (a prop no longer exposed)', () => {
    const { view, apply } = renderCanvas(cardDoc());
    apply([
      {
        t: 'setComponent',
        id: 'card',
        patch: { props: card.props.filter((p) => p.name !== 'title') },
      },
    ]);
    expect(inside(view.container, 'b', 'c-title')?.textContent).toBe('제목');
  });

  it('scopes an overridden style to its instance, after the node rules', () => {
    const { styleText } = renderCanvas(cardDoc());
    const css = styleText();
    expect(css).toContain('.lc-b .lc-c-root {\n  display: flex;');
    expect(css).toContain('background: rgb(255, 0, 0);');
    expect(css).not.toContain('.lc-a .lc-c-root');
    // c-root's own rule (a line that starts with it), which the override must follow.
    const own = css.search(/^\.lc-c-root \{/m);
    expect(own).toBeGreaterThanOrEqual(0);
    expect(css.indexOf('.lc-b .lc-c-root {')).toBeGreaterThan(own);
  });

  it('keeps states and breakpoints over an override, scoped the same way', () => {
    const doc = cardDoc();
    doc.nodes['c-root'] = {
      ...(doc.nodes['c-root'] as (typeof doc.nodes)[string]),
      states: { hover: { background: 'rgb(0, 128, 0)' } },
      responsive: { mobile: { paddingTop: 8 } },
    };
    const css = renderCanvas(doc).styleText();
    expect(css).toContain(
      '.lc-b .lc-c-root:hover, .lc-b .lc-c-root[data-lc-force="hover"] {\n  background: rgb(0, 128, 0);\n}',
    );
    expect(css).toMatch(/@media \(max-width: 767px\) \{\n {2}\.lc-b \.lc-c-root \{/);
  });

  it('pack instance props inside a component take the override', () => {
    const doc = documentOf(
      [
        node('root', { children: ['x'] }),
        node('x', { kind: 'instance', component: local('btn'), props: { label: '저장' } }),
        node('b-root', { children: ['b-probe'] }),
        node('b-probe', { kind: 'instance', component: pack('Probe'), props: { label: '기본' } }),
      ],
      {
        components: {
          btn: {
            id: 'btn',
            name: 'Btn',
            root: 'b-root',
            props: [{ name: 'label', target: { node: 'b-probe', field: 'props.label' } }],
          },
        },
      },
    );
    const { view } = renderCanvas(doc);
    const probe = view.container.querySelector('.lc-b-probe');
    expect(probe?.hasAttribute('data-lc-id')).toBe(false);
    expect(JSON.parse(probe?.getAttribute('data-props') ?? 'null')).toEqual({ label: '저장' });
  });
});

describe('nested and edge cases', () => {
  /** Page instance o of Outer, whose tree holds instance in of Card with its own overrides. */
  const nestedDoc = () =>
    documentOf(
      [
        node('root', { children: ['o'] }),
        node('o', { kind: 'instance', component: local('outer') }),
        node('o-root', { children: ['in'] }),
        node('in', {
          kind: 'instance',
          component: local('card'),
          props: { title: '안쪽', bg: 'rgb(1, 2, 3)' },
        }),
        node('c-root', { style: { background: 'rgb(0, 0, 255)' }, children: ['c-title'] }),
        node('c-title', { kind: 'text', text: '제목' }),
      ],
      { components: { card, outer: { id: 'outer', name: 'Outer', root: 'o-root', props: [] } } },
    );

  it('draws a nested instance with its overrides and no data-lc-id inside the outer one', () => {
    const { view, el, styleText } = renderCanvas(nestedDoc());
    expect(el('o')?.querySelectorAll('[data-lc-id]')).toHaveLength(0);
    expect(el('in')).toBeNull();
    expect(view.container.querySelector('.lc-in .lc-c-title')?.textContent).toBe('안쪽');
    const bg = getComputedStyle(view.container.querySelector('.lc-in .lc-c-root') as HTMLElement);
    expect(bg.backgroundColor).toBe('rgb(1, 2, 3)');
    expect(styleText()).toContain('.lc-in .lc-c-root {');
  });

  it('scopes an override of the nested instance wrapper to the outer instance that sets it', () => {
    const doc = documentOf(
      [
        node('root', { children: ['o1', 'o2'] }),
        node('o1', {
          kind: 'instance',
          component: local('outer'),
          props: { innerBg: 'rgb(10, 20, 30)' },
        }),
        node('o2', { kind: 'instance', component: local('outer') }),
        node('o-root', { children: ['in'] }),
        node('in', {
          kind: 'instance',
          component: local('card'),
          style: { background: 'rgb(200, 200, 200)' },
        }),
        node('c-root', { style: { background: 'rgb(0, 0, 255)' }, children: ['c-title'] }),
        node('c-title', { kind: 'text', text: '제목' }),
      ],
      {
        components: {
          card,
          outer: {
            id: 'outer',
            name: 'Outer',
            root: 'o-root',
            props: [{ name: 'innerBg', target: { node: 'in', field: 'style.background' } }],
          },
        },
      },
    );
    const { view, el, styleText } = renderCanvas(doc);
    const wrapper = (outer: string) =>
      getComputedStyle(view.container.querySelector(`[data-lc-id="${outer}"] .lc-in`) as Element);
    expect(wrapper('o1').backgroundColor).toBe('rgb(10, 20, 30)');
    expect(wrapper('o2').backgroundColor).toBe('rgb(200, 200, 200)');
    expect(el('o1')?.querySelectorAll('[data-lc-id]')).toHaveLength(0);
    expect(styleText()).toContain('.lc-o1 .lc-in {');
    expect(styleText()).not.toContain('.lc-o2 .lc-in');
  });

  it('draws a component that exposes no props like its tree, with no override rules', () => {
    const doc = cardDoc();
    doc.components['card'] = { ...card, props: [] };
    const { view, styleText } = renderCanvas(doc);
    expect(inside(view.container, 'b', 'c-title')?.textContent).toBe('제목');
    expect(styleText()).not.toMatch(/\.lc-[ab] \./);
  });

  it('reports an override style that does not compile as the instance error', () => {
    const doc = cardDoc();
    (doc.nodes['b'] as (typeof doc.nodes)[string]).props = { bg: 'red; color: blue' };
    const onNodeError = vi.fn();
    const { styleText } = renderCanvas(doc, { onNodeError });
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'b', error: expect.any(Error) });
    expect(styleText()).not.toContain('.lc-b .lc-c-root');
  });

  it('reuses override rules while nothing they read changes', () => {
    const cache = createCssCache();
    const doc = cardDoc();
    const first = cache.build(doc, 'root', '');
    const again = cache.build({ ...doc, pages: { ...doc.pages } }, 'root', '');
    expect(again.css).toBe(first.css);
    const recoloured = {
      ...doc,
      nodes: {
        ...doc.nodes,
        b: { ...(doc.nodes['b'] as (typeof doc.nodes)[string]), props: { bg: 'rgb(9, 9, 9)' } },
      },
    };
    expect(cache.build(recoloured, 'root', '').css).toContain('background: rgb(9, 9, 9);');
  });
});
