// Shared fixtures for this package's tests. Not exported from index.ts.
import type { CanvasDocument, CanvasNode, Layout } from './types';

export const STACK: Extract<Layout, { mode: 'stack' }> = {
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
};

/** A node with only the required fields; `extra` overrides any of them. */
export const node = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: STACK,
  style: {},
  children: [],
  ...extra,
});

/**
 * page_home → root ─┬─ hero (stack; tokens, responsive, states, meta)
 *                   │   ├─ title (text, events)
 *                   │   └─ cta (instance of pack ui-kit/Button)
 *                   ├─ free (free layout, no children)
 *                   └─ caption (text)
 */
export function sampleDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { page_home: { id: 'page_home', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: node('root', { children: ['hero', 'free', 'caption'] }),
      hero: node('hero', {
        layout: { ...STACK, gap: { token: 'space.4' } },
        style: { width: 'fill', paddingTop: { token: 'space.4' }, background: '#fff' },
        responsive: { tablet: { width: '50%' } },
        states: { hover: { background: { token: 'color.primary' } } },
        meta: { name: 'Hero' },
        children: ['title', 'cta'],
      }),
      title: node('title', {
        kind: 'text',
        text: 'Hello',
        layout: { mode: 'none' },
        style: { color: { token: 'color.primary' }, fontSize: 32 },
        events: { onClick: 'onTitleClick' },
      }),
      cta: node('cta', {
        kind: 'instance',
        component: { source: 'pack', pack: 'ui-kit', name: 'Button' },
        layout: { mode: 'none' },
        props: { label: 'Start', variant: { bind: 'user.plan' } },
      }),
      free: node('free', { layout: { mode: 'free' } }),
      caption: node('caption', { kind: 'text', text: 'Caption', layout: { mode: 'none' } }),
    },
    components: {},
    tokens: {
      'color.primary': { type: 'color', value: '#3366ff' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
      'font.body': { type: 'string', value: 'Inter, sans-serif' },
    },
  };
}

/** Recursively freezes `value` so any mutation throws in strict mode. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
