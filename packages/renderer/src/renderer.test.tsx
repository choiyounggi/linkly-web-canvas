// @vitest-environment jsdom
import { createRegistry } from '@linkly/registry';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { CanvasRenderer, createDocumentSource } from './index';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderProbe } from './node-view';
import { documentOf, node, pack, renderCanvas, testPack } from './test-helpers';

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(cleanup);

const propsOf = (el: Element | null): Record<string, unknown> =>
  JSON.parse(el?.getAttribute('data-props') ?? 'null') as Record<string, unknown>;

describe('node kinds', () => {
  it('draws a frame as a div (or its allowed tag) with its children', () => {
    const doc = documentOf([
      node('root', { children: ['sec'] }),
      node('sec', { tag: 'section', children: ['leaf'] }),
      node('leaf', { kind: 'text', text: 'hi' }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('root')?.tagName).toBe('DIV');
    expect(el('sec')?.tagName).toBe('SECTION');
    expect(el('sec')?.parentElement).toBe(el('root'));
    expect(el('leaf')?.parentElement).toBe(el('sec'));
  });

  it('draws text in its tag, p by default', () => {
    const doc = documentOf([
      node('root', { children: ['a', 'b', 'c'] }),
      node('a', { kind: 'text', text: '안녕' }),
      node('b', { kind: 'text', tag: 'h1', text: '제목' }),
      node('c', { kind: 'text' }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('a')?.tagName).toBe('P');
    expect(el('a')?.textContent).toBe('안녕');
    expect(el('b')?.tagName).toBe('H1');
    expect(el('b')?.textContent).toBe('제목');
    expect(el('c')?.textContent).toBe('');
  });

  it('draws an image from string src and alt, ignoring anything else', () => {
    const doc = documentOf([
      node('root', { children: ['ok', 'bad'] }),
      node('ok', { kind: 'image', props: { src: 'https://example.test/a.png', alt: '그림' } }),
      node('bad', { kind: 'image', props: { src: 42, alt: { token: 'x' } } }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('ok')?.tagName).toBe('IMG');
    expect(el('ok')?.getAttribute('src')).toBe('https://example.test/a.png');
    expect(el('ok')?.getAttribute('alt')).toBe('그림');
    expect(el('bad')?.hasAttribute('src')).toBe(false);
    expect(el('bad')?.getAttribute('alt')).toBe('');
  });

  it('resolves an image token src and bound alt, and follows token changes', () => {
    const doc = documentOf(
      [
        node('root', { children: ['img'] }),
        node('img', { kind: 'image', props: { src: { token: 'hero' }, alt: { bind: 'title' } } }),
      ],
      { tokens: { hero: { type: 'string', value: 'https://example.test/hero.png' } } },
    );
    const resolveBinding = vi.fn((name: string) => (name === 'title' ? '대표 그림' : undefined));
    const { apply, el } = renderCanvas(doc, { resolveBinding });
    expect(el('img')?.getAttribute('src')).toBe('https://example.test/hero.png');
    expect(el('img')?.getAttribute('alt')).toBe('대표 그림');
    expect(resolveBinding).toHaveBeenCalledWith('title');

    apply([
      {
        t: 'setToken',
        name: 'hero',
        value: { type: 'string', value: 'https://example.test/b.png' },
      },
    ]);
    expect(el('img')?.getAttribute('src')).toBe('https://example.test/b.png');
  });

  it('gives an image an empty src and alt when a token is missing or not a string', () => {
    const doc = documentOf(
      [
        node('root', { children: ['img'] }),
        node('img', { kind: 'image', props: { src: { token: 'size' }, alt: { token: 'gone' } } }),
      ],
      { tokens: { size: { type: 'number', value: 4, unit: 'px' } } },
    );
    const { el } = renderCanvas(doc, { resolveBinding: () => 42 });
    expect(el('img')?.tagName).toBe('IMG');
    expect(el('img')?.hasAttribute('src')).toBe(false);
    expect(el('img')?.getAttribute('alt')).toBe('');
  });

  it('draws an element with its allowed tag and children', () => {
    const doc = documentOf([
      node('root', { children: ['btn'] }),
      node('btn', { kind: 'element', tag: 'button', layout: { mode: 'none' }, children: ['t'] }),
      node('t', { kind: 'text', tag: 'span', text: '눌러' }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('btn')?.tagName).toBe('BUTTON');
    expect(el('btn')?.textContent).toBe('눌러');
  });

  it('draws a pack instance as the registry component with className and data-lc-id', () => {
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', { kind: 'instance', component: pack('Probe'), props: { label: '이름' } }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('p')?.tagName).toBe('OUTPUT');
    expect(el('p')?.className).toBe('lc-p');
    expect(propsOf(el('p'))).toEqual({ label: '이름' });
  });

  it('draws a local instance as its component subtree', () => {
    const doc = documentOf(
      [
        node('root', { children: ['inst'] }),
        node('inst', { kind: 'instance', component: { source: 'local', id: 'card' } }),
        node('card-root', { children: ['card-text'] }),
        node('card-text', { kind: 'text', text: '카드' }),
      ],
      { components: { card: { id: 'card', name: 'Card', root: 'card-root', props: [] } } },
    );
    const { el, byClass } = renderCanvas(doc);
    expect(el('inst')?.className).toBe('lc-inst');
    expect(byClass('card-root')?.parentElement).toBe(el('inst'));
    expect(byClass('card-text')?.textContent).toBe('카드');
  });

  it('draws a code island as a placeholder box', () => {
    const doc = documentOf([
      node('root', { children: ['code'] }),
      node('code', { kind: 'code-island' }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('code')?.getAttribute('data-lc-placeholder')).toBe('code-island');
    expect(el('code')?.textContent).toBe('코드 영역');
  });

  it('puts data-lc-id and lc-<id> on the outermost element of every kind', () => {
    const doc = documentOf(
      [
        node('root', { children: ['f', 't', 'i', 'e', 'p', 'l', 'c'] }),
        node('f'),
        node('t', { kind: 'text', text: 'x' }),
        node('i', { kind: 'image' }),
        node('e', { kind: 'element', tag: 'nav' }),
        node('p', { kind: 'instance', component: pack('Box') }),
        node('l', { kind: 'instance', component: { source: 'local', id: 'cmp' } }),
        node('c', { kind: 'code-island' }),
        node('cmp-root'),
      ],
      { components: { cmp: { id: 'cmp', name: 'Cmp', root: 'cmp-root', props: [] } } },
    );
    const { view } = renderCanvas(doc);
    for (const id of ['root', 'f', 't', 'i', 'e', 'p', 'l', 'c']) {
      const outer = view.container.querySelector(`[data-lc-id="${id}"]`);
      expect(outer?.classList.contains(`lc-${id}`), id).toBe(true);
      expect(outer?.parentElement?.closest('[data-lc-id]')?.getAttribute('data-lc-id')).toBe(
        id === 'root' ? undefined : 'root',
      );
    }
  });
});

describe('tags', () => {
  it.each(['script', 'style', 'iframe', 'object', 'embed', 'marquee', ''])(
    'draws a disallowed tag %j as div',
    (tag) => {
      const doc = documentOf([
        node('root', { children: ['x', 'y'] }),
        node('x', { kind: 'element', tag, layout: { mode: 'none' } }),
        node('y', { kind: 'text', tag, text: 'alert(1)' }),
      ]);
      const { el, view } = renderCanvas(doc);
      expect(el('x')?.tagName).toBe('DIV');
      expect(el('y')?.tagName).toBe('DIV');
      expect(view.container.querySelector('script, iframe, object, embed')).toBeNull();
    },
  );

  // An allowed name in other letter case or with spaces is not the allowed tag.
  it.each([
    ['Div', 'DIV'],
    ['Section', 'DIV'],
    ['H1', 'DIV'],
    ['ScRiPt', 'DIV'],
    [' p', 'DIV'],
    ['p ', 'DIV'],
  ])('matches tag %j exactly and draws %s', (tag, expected) => {
    const doc = documentOf([
      node('root', { children: ['x', 'y'] }),
      node('x', { kind: 'element', tag, layout: { mode: 'none' } }),
      node('y', { kind: 'text', tag, text: 't' }),
    ]);
    const { el, view } = renderCanvas(doc);
    expect(el('x')?.tagName).toBe(expected);
    expect(el('y')?.tagName).toBe(expected);
    expect(view.container.querySelector('script')).toBeNull();
  });

  it('gives a void tag no children instead of crashing', () => {
    const onNodeError = vi.fn();
    const doc = documentOf([
      node('root', { children: ['hr', 'br'] }),
      node('hr', { tag: 'hr', children: ['kid'] }),
      node('br', { kind: 'text', tag: 'br', text: 'x' }),
      node('kid', { kind: 'text', text: 'kid' }),
    ]);
    const { el } = renderCanvas(doc, { onNodeError });
    expect(el('hr')?.tagName).toBe('HR');
    expect(el('br')?.tagName).toBe('BR');
    expect(el('kid')).toBeNull();
    expect(onNodeError).not.toHaveBeenCalled();
  });
});

describe('props', () => {
  it('resolves token props: colors and strings as values, numbers as numbers, missing as undefined', () => {
    const doc = documentOf(
      [
        node('root', { children: ['p'] }),
        node('p', {
          kind: 'instance',
          component: pack('Probe'),
          props: {
            label: { token: 'color.primary' },
            size: { token: 'space.4' },
            ratio: { token: 'line.ratio' },
            gap: { token: 'font.name' },
            missing: { token: 'nope' },
          },
        }),
      ],
      {
        tokens: {
          'color.primary': { type: 'color', value: '#3366ff' },
          'space.4': { type: 'number', value: 16, unit: 'px' },
          'line.ratio': { type: 'number', value: 1.5, unit: 'none' },
          'font.name': { type: 'string', value: 'Pretendard' },
        },
      },
    );
    const { el } = renderCanvas(doc);
    expect(propsOf(el('p'))).toEqual({
      label: '#3366ff',
      size: 16,
      ratio: 1.5,
      gap: 'Pretendard',
    });
  });

  it('passes resolveBinding(name) for a bind prop, undefined by default', () => {
    const resolveBinding = vi.fn((name: string) => ({ name: `user:${name}` }));
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', { kind: 'instance', component: pack('Probe'), props: { user: { bind: 'me' } } }),
    ]);
    const bound = renderCanvas(doc, { resolveBinding });
    expect(resolveBinding).toHaveBeenCalledWith('me');
    expect(propsOf(bound.el('p'))).toEqual({ user: { name: 'user:me' } });
    cleanup();
    const unbound = renderCanvas(doc);
    expect(propsOf(unbound.el('p'))).toEqual({});
  });

  it('passes a binding’s example data while resolveBinding gives undefined, its value otherwise', () => {
    const sample = [{ name: 'Kim', email: 'kim@example.com' }];
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', {
        kind: 'instance',
        component: pack('Probe'),
        props: { user: { bind: 'users', sample }, label: { bind: 'title' } },
      }),
    ]);
    const preview = renderCanvas(doc);
    expect(propsOf(preview.el('p'))).toEqual({ user: sample });
    cleanup();
    const live = renderCanvas(doc, { resolveBinding: () => [{ name: 'Lee' }] });
    expect(propsOf(live.el('p'))).toEqual({ user: [{ name: 'Lee' }], label: [{ name: 'Lee' }] });
  });

  it('passes example data only to a data prop; a text prop’s sample is not passed', () => {
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', {
        kind: 'instance',
        component: pack('Probe'),
        props: {
          user: { bind: 'me', sample: { name: 'Kim' } },
          label: { bind: 'title', sample: { text: 'x' } },
        },
      }),
    ]);
    const { el } = renderCanvas(doc);
    expect(propsOf(el('p'))).toEqual({ user: { name: 'Kim' } });
  });

  it('passes neither event props, node.events nor props the manifest does not declare', () => {
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', {
        kind: 'instance',
        component: pack('Probe'),
        props: { label: 'x', onPress: 'handlePress', dangerouslySetInnerHTML: { __html: '<i>' } },
        events: { onPress: 'handlePress' },
      }),
    ]);
    const { el } = renderCanvas(doc);
    expect(propsOf(el('p'))).toEqual({ label: 'x' });
  });

  it('wraps a wrapper-target component in div.lc-<id> and gives it no className', () => {
    const doc = documentOf([
      node('root', { children: ['w'] }),
      node('w', { kind: 'instance', component: pack('Wrapped'), children: ['kid'] }),
      node('kid', { kind: 'text', text: '안' }),
    ]);
    const { el } = renderCanvas(doc);
    const wrapper = el('w');
    expect(wrapper?.tagName).toBe('DIV');
    expect(wrapper?.className).toBe('lc-w');
    const inner = wrapper?.firstElementChild;
    expect(inner?.getAttribute('data-wrapped')).toBe('');
    expect(inner?.getAttribute('data-has-class')).toBe('false');
    expect(inner?.hasAttribute('data-lc-id')).toBe(false);
    expect(el('kid')?.parentElement).toBe(inner);
  });

  it('draws children only for components that can have them', () => {
    const doc = documentOf([
      node('root', { children: ['box', 'probe'] }),
      node('box', { kind: 'instance', component: pack('Box'), children: ['a'] }),
      node('probe', { kind: 'instance', component: pack('Probe'), children: ['b'] }),
      node('a', { kind: 'text', text: 'a' }),
      node('b', { kind: 'text', text: 'b' }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('a')?.parentElement).toBe(el('box'));
    expect(el('b')).toBeNull();
  });
});

describe('re-rendering', () => {
  const renders = new Map<string, number>();
  beforeEach(() => {
    renders.clear();
    renderProbe.onNodeRender = (id) => renders.set(id, (renders.get(id) ?? 0) + 1);
  });
  afterEach(() => {
    renderProbe.onNodeRender = null;
  });

  const tree = () =>
    documentOf([
      node('root', { children: ['left', 'mid', 'right'] }),
      node('left', { kind: 'text', text: 'l' }),
      node('mid', { children: ['kid1', 'kid2'] }),
      node('right', { kind: 'instance', component: pack('Box'), children: ['kid3'] }),
      node('kid1', { kind: 'text', text: '1' }),
      node('kid2', { kind: 'text', text: '2' }),
      node('kid3', { kind: 'text', text: '3' }),
    ]);

  it('re-renders only the node that changed, not its parent, siblings or children', () => {
    const { apply, styleText } = renderCanvas(tree());
    expect(renders.get('mid')).toBe(1);
    renders.clear();
    apply([{ t: 'setStyle', id: 'mid', patch: { background: '#ff0000' } }]);
    expect(Object.fromEntries(renders)).toEqual({ mid: 1 });
    expect(styleText()).toContain('background: #ff0000');
  });

  it('re-renders a pack instance node alone when its props change', () => {
    const { apply, el } = renderCanvas(tree());
    renders.clear();
    apply([{ t: 'setText', id: 'kid3', text: '셋' }]);
    expect(Object.fromEntries(renders)).toEqual({ kid3: 1 });
    expect(el('kid3')?.textContent).toBe('셋');
  });

  it('re-renders no NodeView when only tokens change, yet token props update', () => {
    const doc = documentOf(
      [
        node('root', { children: ['p'] }),
        node('p', { kind: 'instance', component: pack('Probe'), props: { label: { token: 'c' } } }),
      ],
      { tokens: { c: { type: 'color', value: '#000000' } } },
    );
    const { apply, el } = renderCanvas(doc);
    renders.clear();
    apply([{ t: 'setToken', name: 'c', value: { type: 'color', value: '#ffffff' } }]);
    expect(renders.size).toBe(0);
    expect(propsOf(el('p'))).toEqual({ label: '#ffffff' });
  });
});

describe('errors', () => {
  beforeEach(() => {
    // React reports errors caught by a boundary through console.error.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const withBoom = (fail: boolean, message = 'kaboom') =>
    documentOf([
      node('root', { children: ['before', 'boom', 'after'] }),
      node('before', { kind: 'text', text: '앞' }),
      node('boom', { kind: 'instance', component: pack('Boom'), props: { fail, message } }),
      node('after', { kind: 'text', text: '뒤' }),
    ]);

  it('swaps a throwing component for an error box, keeps siblings, reports once, then recovers', () => {
    const onNodeError = vi.fn();
    const { apply, el } = renderCanvas(withBoom(true), { onNodeError });
    const box = el('boom');
    expect(box?.hasAttribute('data-lc-error')).toBe(true);
    expect(box?.className).toBe('lc-boom');
    expect(box?.textContent).toBe('렌더 오류: kaboom');
    expect(el('before')?.textContent).toBe('앞');
    expect(el('after')?.textContent).toBe('뒤');
    expect(el('root')?.children).toHaveLength(3);
    expect(onNodeError).toHaveBeenCalledTimes(1);
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'boom', error: expect.any(Error) });

    apply([{ t: 'setProps', id: 'boom', patch: { fail: false } }]);
    expect(el('boom')?.hasAttribute('data-lc-error')).toBe(false);
    expect(el('boom')?.textContent).toBe('ok');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('tries a failed node again when the tokens object changes', () => {
    const onNodeError = vi.fn();
    const doc = documentOf(
      [
        node('root', { children: ['boom'] }),
        node('boom', {
          kind: 'instance',
          component: pack('Boom'),
          props: { fail: { token: 'flag' }, message: 'token says no' },
        }),
      ],
      { tokens: { flag: { type: 'number', value: 1, unit: 'none' } } },
    );
    const { apply, el } = renderCanvas(doc, { onNodeError });
    expect(el('boom')?.textContent).toBe('렌더 오류: token says no');
    expect(onNodeError).toHaveBeenCalledTimes(1);

    apply([{ t: 'setToken', name: 'flag', value: { type: 'number', value: 0, unit: 'none' } }]);
    expect(el('boom')?.hasAttribute('data-lc-error')).toBe(false);
    expect(el('boom')?.textContent).toBe('ok');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('keeps the error box when the document changes but the tokens object does not', () => {
    const onNodeError = vi.fn();
    const { apply, el } = renderCanvas(withBoom(true), { onNodeError });
    apply([{ t: 'setText', id: 'before', text: '앞2' }]);
    expect(el('before')?.textContent).toBe('앞2');
    expect(el('boom')?.textContent).toBe('렌더 오류: kaboom');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('tries a failed node again when the registry changes', () => {
    const onNodeError = vi.fn();
    const registry = createRegistry();
    const broken = testPack();
    const AlwaysThrows = () => {
      throw new Error('old pack');
    };
    registry.registerPack({
      ...broken,
      components: broken.components.map((entry) =>
        entry.manifest.name === 'Boom' ? { ...entry, component: AlwaysThrows } : entry,
      ),
    });
    const { el } = renderCanvas(withBoom(false), { registry, onNodeError });
    expect(el('boom')?.textContent).toBe('렌더 오류: old pack');
    expect(onNodeError).toHaveBeenCalledTimes(1);

    act(() => {
      registry.unregisterPack('test');
      registry.registerPack(testPack());
    });
    expect(el('boom')?.hasAttribute('data-lc-error')).toBe(false);
    expect(el('boom')?.textContent).toBe('ok');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });

  it('cuts the error message to 120 characters', () => {
    const { el } = renderCanvas(withBoom(true, 'x'.repeat(500)));
    expect(el('boom')?.textContent).toBe(`렌더 오류: ${'x'.repeat(120)}`);
  });

  it('draws a local instance that contains itself as an error box without looping', () => {
    const onNodeError = vi.fn();
    const doc = documentOf(
      [
        node('root', { children: ['outer'] }),
        node('outer', { kind: 'instance', component: { source: 'local', id: 'loop' } }),
        node('loop-root', { children: ['inner'] }),
        node('inner', { kind: 'instance', component: { source: 'local', id: 'loop' } }),
      ],
      { components: { loop: { id: 'loop', name: 'Loop', root: 'loop-root', props: [] } } },
    );
    const { el, byClass, view } = renderCanvas(doc, { onNodeError });
    expect(el('outer')?.hasAttribute('data-lc-error')).toBe(false);
    // Inside the instance: no data-lc-id, so the box is found by its class.
    expect(el('inner')).toBeNull();
    expect(byClass('inner')?.hasAttribute('data-lc-error')).toBe(true);
    expect(byClass('inner')?.textContent).toContain('local component loop contains itself');
    expect(view.container.querySelectorAll('.lc-loop-root')).toHaveLength(1);
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'inner', error: expect.any(Error) });
  });

  it('draws an instance without a component ref as an error box', () => {
    const onNodeError = vi.fn();
    const doc = documentOf([node('root', { children: ['i'] }), node('i', { kind: 'instance' })]);
    const { el } = renderCanvas(doc, { onNodeError });
    expect(el('i')?.textContent).toBe('렌더 오류: instance i has no component');
    expect(onNodeError).toHaveBeenCalledTimes(1);
  });
});

describe('boundaries', () => {
  it('draws a missing pack component as a placeholder, then the real one once the pack registers', () => {
    const registry = createRegistry();
    const doc = documentOf([
      node('root', { children: ['p'] }),
      node('p', { kind: 'instance', component: pack('Probe'), props: { label: 'later' } }),
    ]);
    const { el } = renderCanvas(doc, { registry });
    expect(el('p')?.hasAttribute('data-lc-missing')).toBe(true);
    expect(el('p')?.className).toBe('lc-p');
    expect(el('p')?.textContent).toBe('없는 컴포넌트: test/Probe');
    act(() => registry.registerPack(testPack()));
    expect(el('p')?.tagName).toBe('OUTPUT');
    expect(propsOf(el('p'))).toEqual({ label: 'later' });
  });

  it('draws a missing local component as a placeholder', () => {
    const doc = documentOf([
      node('root', { children: ['l'] }),
      node('l', { kind: 'instance', component: { source: 'local', id: 'gone' } }),
    ]);
    const { el } = renderCanvas(doc);
    expect(el('l')?.textContent).toBe('없는 컴포넌트: local/gone');
  });

  it('draws a frame with no children as an empty element', () => {
    const { el } = renderCanvas(documentOf([node('root')]));
    expect(el('root')?.tagName).toBe('DIV');
    expect(el('root')?.childNodes).toHaveLength(0);
  });

  it('draws nothing for a hidden node and draws it again once shown', () => {
    const doc = documentOf([
      node('root', { children: ['a', 'b'] }),
      node('a', { kind: 'text', text: 'a', meta: { hidden: true } }),
      node('b', { kind: 'text', text: 'b' }),
    ]);
    const { apply, el } = renderCanvas(doc);
    expect(el('a')).toBeNull();
    expect(el('b')?.textContent).toBe('b');
    apply([{ t: 'setMeta', id: 'a', patch: { hidden: false } }]);
    expect(el('a')?.textContent).toBe('a');
  });

  it('draws nothing and reports when rootId does not exist', () => {
    const onNodeError = vi.fn();
    const { view } = renderCanvas(documentOf([node('root')]), { rootId: 'nope', onNodeError });
    expect(view.container.querySelector('[data-lc-id]')).toBeNull();
    expect(onNodeError).toHaveBeenCalledTimes(1);
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'nope', error: expect.any(Error) });
  });

  it('reports a missing root once under StrictMode, and again after it comes back and goes', () => {
    const onNodeError = vi.fn();
    const source = createDocumentSource(documentOf([node('root')]));
    const registry = createRegistry();
    const { container } = render(
      <StrictMode>
        <CanvasRenderer
          source={source}
          registry={registry}
          rootId="nope"
          onNodeError={onNodeError}
        />
      </StrictMode>,
    );
    expect(container.querySelector('[data-lc-id]')).toBeNull();
    expect(onNodeError).toHaveBeenCalledTimes(1);
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'nope', error: expect.any(Error) });

    const without = source.getSnapshot();
    act(() => source.setDocument({ ...without, nodes: { ...without.nodes, nope: node('nope') } }));
    expect(container.querySelector('[data-lc-id="nope"]')).not.toBeNull();
    expect(onNodeError).toHaveBeenCalledTimes(1);
    act(() => source.setDocument(without));
    expect(onNodeError).toHaveBeenCalledTimes(2);
  });

  it('draws only the stylesheet for a document with no nodes', () => {
    const onNodeError = vi.fn();
    const { view, styleText } = renderCanvas(documentOf([]), { rootId: 'root', onNodeError });
    expect(view.container.querySelector('[data-lc-id]')).toBeNull();
    expect(styleText()).toContain('box-sizing: border-box');
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'root', error: expect.any(Error) });
  });

  it('treats a node id such as constructor as missing, not as Object.prototype', () => {
    const onNodeError = vi.fn();
    const { view } = renderCanvas(documentOf([node('root')]), {
      rootId: 'constructor',
      onNodeError,
    });
    expect(view.container.querySelector('[data-lc-id]')).toBeNull();
    expect(onNodeError).toHaveBeenCalledWith({ nodeId: 'constructor', error: expect.any(Error) });
  });
});

describe('uncontrolled inputs', () => {
  it('remounts when defaultValue changes, so the DOM shows the new value', () => {
    const doc = documentOf([
      node('root', { children: ['f'] }),
      node('f', { kind: 'instance', component: pack('Field'), props: { defaultValue: '처음' } }),
    ]);
    const { apply, el } = renderCanvas(doc);
    const input = el('f') as HTMLInputElement;
    expect(input.value).toBe('처음');
    fireEvent.change(input, { target: { value: '사용자가 입력' } });
    apply([{ t: 'setProps', id: 'f', patch: { defaultValue: '바뀜' } }]);
    expect((el('f') as HTMLInputElement).value).toBe('바뀜');
  });

  it('keeps the typed value when something other than defaultValue changes', () => {
    const doc = documentOf([
      node('root', { children: ['f'] }),
      node('f', { kind: 'instance', component: pack('Field'), props: { defaultValue: '처음' } }),
    ]);
    const { apply, el } = renderCanvas(doc);
    fireEvent.change(el('f') as HTMLInputElement, { target: { value: '입력함' } });
    apply([{ t: 'setStyle', id: 'f', patch: { width: 120 } }]);
    expect((el('f') as HTMLInputElement).value).toBe('입력함');
  });
});
