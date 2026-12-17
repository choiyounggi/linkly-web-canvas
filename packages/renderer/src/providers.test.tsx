// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasRenderer, type CanvasProvider } from './index';
import { documentOf, node, renderCanvas } from './test-helpers';

afterEach(cleanup);

const named =
  (name: string) =>
  ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => (
    <div data-provider={name} data-props={JSON.stringify(props)}>
      {children}
    </div>
  );

const Outer = named('outer');
const Inner = named('inner');

const doc = documentOf([
  node('root', { children: ['t'] }),
  node('t', { kind: 'text', text: '안' }),
]);

describe('CanvasRenderer providers', () => {
  it('wraps the drawn nodes in every provider, the first outermost', () => {
    const providers: CanvasProvider[] = [
      { component: Outer, props: {} },
      { component: Inner, props: {} },
    ];
    const { el, view } = renderCanvas(doc, { providers });
    const outer = view.container.querySelector('[data-provider="outer"]');
    const inner = view.container.querySelector('[data-provider="inner"]');
    expect(inner?.parentElement).toBe(outer);
    expect(el('root')?.parentElement).toBe(inner);
    expect(el('t')?.textContent).toBe('안');
  });

  it('passes each provider its props, a theme object included', () => {
    const theme = { palette: { primary: '#123456' } };
    const { view } = renderCanvas(doc, {
      providers: [{ component: Outer, props: { theme, 'data-testid': 'p' } }],
    });
    const props = view.container
      .querySelector('[data-provider="outer"]')
      ?.getAttribute('data-props');
    expect(JSON.parse(props!)).toEqual({ theme, 'data-testid': 'p' });
  });

  it('draws the nodes with no wrapper when providers is empty or left out', () => {
    for (const providers of [[], undefined]) {
      const { el, view } = renderCanvas(doc, providers === undefined ? {} : { providers });
      expect(view.container.querySelector('[data-provider]')).toBeNull();
      expect(el('root')?.parentElement).toBe(view.container);
      cleanup();
    }
  });

  it('draws the nodes without providers and reports it when a provider throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('provider broke');
    };
    const errors: { nodeId: string | null; error: unknown }[] = [];
    const { el, view } = renderCanvas(doc, {
      providers: [
        { component: Outer, props: {} },
        { component: Broken, props: {} },
      ],
      onNodeError: (error) => errors.push(error),
    });
    expect(el('t')?.textContent).toBe('안');
    expect(view.container.querySelector('[data-provider]')).toBeNull();
    expect(errors).toEqual([{ nodeId: null, error: new Error('provider broke') }]);
    vi.restoreAllMocks();
  });

  it('draws the new providers again when they replace the providers that threw', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('provider broke');
    };
    const errors: { nodeId: string | null; error: unknown }[] = [];
    const onNodeError = (error: { nodeId: string | null; error: unknown }) => errors.push(error);
    const { el, view, source, registry } = renderCanvas(doc, {
      providers: [{ component: Broken, props: {} }],
      onNodeError,
    });
    expect(view.container.querySelector('[data-provider]')).toBeNull();
    expect(errors).toHaveLength(1);
    view.rerender(
      <CanvasRenderer
        source={source}
        registry={registry}
        rootId="root"
        providers={[{ component: Outer, props: {} }]}
        onNodeError={onNodeError}
      />,
    );
    const outer = view.container.querySelector('[data-provider="outer"]');
    expect(outer).not.toBeNull();
    expect(el('t')?.closest('[data-provider="outer"]')).toBe(outer);
    expect(errors).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('draws a provider given no theme prop (its theme failed) around the nodes', () => {
    const { el, view } = renderCanvas(doc, { providers: [{ component: Outer, props: {} }] });
    const outer = view.container.querySelector('[data-provider="outer"]');
    expect(JSON.parse(outer!.getAttribute('data-props')!)).toEqual({});
    expect(el('t')?.closest('[data-provider="outer"]')).toBe(outer);
  });
});
