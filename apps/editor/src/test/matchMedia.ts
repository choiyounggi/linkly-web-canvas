import { vi } from 'vitest';

type Listener = () => void;

const MIN_WIDTH = /^\(min-width:\s*(\d+)px\)$/;

function parseMinWidth(query: string): number {
  const match = MIN_WIDTH.exec(query);
  if (!match) throw new Error(`matchMedia stub: unsupported media query "${query}"`);
  return Number(match[1]);
}

/**
 * Replaces `window.matchMedia` with one that evaluates `(min-width: Npx)`
 * against a fake viewport width, so a wrong breakpoint in the query fails the
 * test. Any other query throws. `setWidth` notifies only the listeners whose
 * result changed, as browsers do.
 */
export function stubViewportWidth(initialWidth: number) {
  let width = initialWidth;
  const subscribers = new Map<Listener, number>();
  const addEventListener = vi.fn<(type: string, listener: Listener) => void>();
  const removeEventListener = vi.fn<(type: string, listener: Listener) => void>();

  vi.stubGlobal('matchMedia', (query: string) => {
    const minWidth = parseMinWidth(query);
    return {
      media: query,
      get matches() {
        return width >= minWidth;
      },
      addEventListener: (type: string, listener: Listener) => {
        addEventListener(type, listener);
        subscribers.set(listener, minWidth);
      },
      removeEventListener: (type: string, listener: Listener) => {
        removeEventListener(type, listener);
        subscribers.delete(listener);
      },
    };
  });

  const setWidth = (next: number) => {
    const changed = [...subscribers].filter(([, min]) => width >= min !== next >= min);
    width = next;
    changed.forEach(([listener]) => listener());
  };

  return { setWidth, addEventListener, removeEventListener };
}
