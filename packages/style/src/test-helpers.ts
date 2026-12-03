// Shared fixtures for this package's tests and e2e check. Not exported from index.ts.
import type { CanvasDocument, CanvasNode, Layout } from '@linkly/ir';

type Stack = Extract<Layout, { mode: 'stack' }>;

export const column = (extra: Partial<Stack> = {}): Stack => ({
  mode: 'stack',
  direction: 'column',
  gap: 0,
  align: 'stretch',
  justify: 'start',
  wrap: false,
  ...extra,
});

export const row = (extra: Partial<Stack> = {}): Stack => column({ direction: 'row', ...extra });

export const NONE: Layout = { mode: 'none' };

/** A node with only the required fields (layout none); `extra` overrides any of them. */
export const node = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind: 'frame',
  props: {},
  layout: NONE,
  style: {},
  children: [],
  ...extra,
});

/** One page whose root is nodes[0]. */
export function docOf(nodes: CanvasNode[], tokens: CanvasDocument['tokens'] = {}): CanvasDocument {
  const root = nodes[0]?.id ?? 'root';
  return {
    schemaVersion: 1,
    pages: { page: { id: 'page', name: 'Page', route: '/', root } },
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    components: {},
    tokens,
  };
}

/**
 * A login screen:
 * root (column, centred) ─ card (column, 400px, mobile: fill)
 *   ├─ logo (free) ─ dot (x 4, y 4)
 *   ├─ title (text)
 *   ├─ email, password (input; fill → stretch; focus border)
 *   └─ actions (row, fill) ─┬─ remember (hug)
 *                           └─ submit (button; fill → takes the rest; hover, disabled)
 */
export function loginDocument(): CanvasDocument {
  const input = (id: string, placeholder: string): CanvasNode =>
    node(id, {
      kind: 'element',
      tag: 'input',
      props: { placeholder },
      style: {
        width: 'fill',
        height: 40,
        paddingLeft: 12,
        borderWidth: 1,
        borderColor: { token: 'color.border' },
        borderRadius: 8,
      },
      states: { focus: { borderColor: { token: 'color.primary' } } },
    });
  return docOf(
    [
      node('root', {
        layout: column({ align: 'center', justify: 'center' }),
        style: {
          width: 'fill',
          minHeight: 600,
          paddingTop: { token: 'space.6' },
          background: { token: 'color.surface' },
        },
        children: ['card'],
      }),
      node('card', {
        layout: column({ gap: { token: 'space.4' } }),
        style: {
          width: 400,
          paddingTop: { token: 'space.6' },
          paddingRight: { token: 'space.6' },
          paddingBottom: { token: 'space.6' },
          paddingLeft: { token: 'space.6' },
          background: '#ffffff',
          borderWidth: 1,
          borderColor: { token: 'color.border' },
          borderRadius: 12,
          shadow: '0 8px 24px rgba(15, 23, 42, 0.08)',
        },
        responsive: { mobile: { width: 'fill', borderRadius: 0 } },
        children: ['logo', 'title', 'email', 'password', 'actions'],
      }),
      node('logo', {
        layout: { mode: 'free' },
        style: { width: 32, height: 32, background: { token: 'color.primary' }, borderRadius: 8 },
        children: ['dot'],
      }),
      node('dot', {
        style: { x: 4, y: 4, width: 8, height: 8, background: '#ffffff', borderRadius: 4 },
      }),
      node('title', {
        kind: 'text',
        text: 'Sign in',
        style: {
          fontFamily: { token: 'font.body' },
          fontSize: 24,
          fontWeight: 700,
          lineHeight: { token: 'line.tight' },
          color: { token: 'color.text' },
        },
        responsive: { mobile: { fontSize: 20 } },
      }),
      input('email', 'Email'),
      input('password', 'Password'),
      node('actions', {
        layout: row({ gap: 8, align: 'center', justify: 'space-between' }),
        style: { width: 'fill' },
        children: ['remember', 'submit'],
      }),
      node('remember', {
        kind: 'text',
        text: 'Remember me',
        style: { width: 'hug', fontSize: 14, color: { token: 'color.text' } },
      }),
      node('submit', {
        kind: 'element',
        tag: 'button',
        text: 'Sign in',
        style: {
          width: 'fill',
          height: 40,
          background: { token: 'color.primary' },
          color: '#ffffff',
          borderRadius: 8,
          fontWeight: 600,
        },
        states: {
          hover: { background: { token: 'color.primary-hover' } },
          disabled: { opacity: 0.5 },
        },
      }),
    ],
    {
      'color.primary': { type: 'color', value: '#2563eb' },
      'color.primary-hover': { type: 'color', value: '#1d4ed8' },
      'color.surface': { type: 'color', value: '#f8fafc' },
      'color.border': { type: 'color', value: '#e2e8f0' },
      'color.text': { type: 'color', value: '#0f172a' },
      'space.4': { type: 'number', value: 16, unit: 'px' },
      'space.6': { type: 'number', value: 24, unit: 'px' },
      'font.body': { type: 'string', value: 'Inter, sans-serif' },
      'line.tight': { type: 'number', value: 1.3, unit: 'none' },
    },
  );
}
