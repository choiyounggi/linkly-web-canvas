// @vitest-environment jsdom
import type { CanvasDocument } from '@linkly/ir';
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasRenderer, type ForcedState } from './index';
import { documentOf, node, pack, renderCanvas } from './test-helpers';

afterEach(cleanup);

const tree = (): CanvasDocument =>
  documentOf([
    node('root', { children: ['a', 'b', 'btn'] }),
    node('a', { style: { background: '#fff' }, states: { hover: { background: '#eee' } } }),
    node('b', { kind: 'text', text: 'b' }),
    node('btn', { kind: 'instance', component: pack('Probe'), props: { label: 'x' } }),
  ]);

/** Renders `doc`; `force(next)` re-renders with a new forcedState prop. */
function setup(doc: CanvasDocument, initial: ForcedState | null = null) {
  const onNodeError = vi.fn();
  const canvas = renderCanvas(doc, { forcedState: initial, onNodeError });
  const force = (forcedState: ForcedState | null) => {
    canvas.view.rerender(
      <CanvasRenderer
        source={canvas.source}
        registry={canvas.registry}
        rootId="root"
        forcedState={forcedState}
        onNodeError={onNodeError}
      />,
    );
  };
  const forcedIds = () =>
    [...canvas.view.container.querySelectorAll('[data-lc-force]')].map((el) => [
      el.getAttribute('data-lc-id'),
      el.getAttribute('data-lc-force'),
    ]);
  return { ...canvas, force, forcedIds, onNodeError };
}

describe('forcedState', () => {
  it('puts data-lc-force on the forced node only', () => {
    const { forcedIds } = setup(tree(), { id: 'a', state: 'hover' });
    expect(forcedIds()).toEqual([['a', 'hover']]);
  });

  it('moves, changes and clears with the prop', () => {
    const { force, forcedIds } = setup(tree());
    expect(forcedIds()).toEqual([]);
    force({ id: 'a', state: 'active' });
    expect(forcedIds()).toEqual([['a', 'active']]);
    force({ id: 'b', state: 'focus' });
    expect(forcedIds()).toEqual([['b', 'focus']]);
    force(null);
    expect(forcedIds()).toEqual([]);
  });

  it('hands a pack component the attribute with its className props', () => {
    const { el } = setup(tree(), { id: 'btn', state: 'disabled' });
    // The test Probe shows every prop except className, data-lc-id and children.
    const props = JSON.parse(el('btn')?.getAttribute('data-props') ?? '{}') as object;
    expect(props).toEqual({ label: 'x', 'data-lc-force': 'disabled' });
  });

  it('stays on the node after its node object is replaced', () => {
    const { apply, el, forcedIds } = setup(tree(), { id: 'a', state: 'hover' });
    apply([{ t: 'setStyle', id: 'a', patch: { paddingTop: 4 } }]);
    apply([{ t: 'setStyle', id: 'a', state: 'hover', patch: { background: '#ddd' } }]);
    expect(el('a')?.getAttribute('data-lc-force')).toBe('hover');
    expect(forcedIds()).toEqual([['a', 'hover']]);
  });

  it('ignores an id the document does not have, without an error', () => {
    const { forcedIds, onNodeError, apply } = setup(tree(), { id: 'nope', state: 'hover' });
    expect(forcedIds()).toEqual([]);
    // The forced node removed from the document: nothing left to mark.
    const second = setup(tree(), { id: 'a', state: 'hover' });
    second.apply([{ t: 'remove', id: 'a' }]);
    expect(second.forcedIds()).toEqual([]);
    apply([{ t: 'setStyle', id: 'a', patch: { paddingTop: 2 } }]);
    expect(onNodeError).not.toHaveBeenCalled();
    expect(second.onNodeError).not.toHaveBeenCalled();
  });

  it('does not mark a node drawn inside a local instance', () => {
    const doc = documentOf(
      [
        node('root', { children: ['inst'] }),
        node('inst', { kind: 'instance', component: { source: 'local', id: 'card' } }),
        node('card-root', { states: { hover: { opacity: 0.5 } } }),
      ],
      { components: { card: { id: 'card', name: 'Card', root: 'card-root', props: [] } } },
    );
    const { forcedIds, byClass } = setup(doc, { id: 'card-root', state: 'hover' });
    expect(byClass('card-root')).not.toBeNull();
    expect(forcedIds()).toEqual([]);
  });

  it('compiles the canvas state rules with the data-lc-force selector', () => {
    const { styleText } = setup(tree());
    expect(styleText()).toContain('.lc-a:hover, .lc-a[data-lc-force="hover"] {');
  });
});
