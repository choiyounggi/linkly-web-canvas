import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { mount } from './mount';

/** Stubs matchMedia with a controllable `matches` and returns a way to change it. */
function stubMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) => {
    matches = next;
    listeners.forEach((listener) => listener());
  };
}

describe('App', () => {
  it('shows the editor when the viewport is at least 768px wide', () => {
    stubMatchMedia(true);
    render(<App />);
    expect(screen.getByTestId('editor-shell')).toBeTruthy();
    expect(screen.queryByTestId('small-screen-notice')).toBeNull();
  });

  it('shows only the small-screen notice below 768px', () => {
    stubMatchMedia(false);
    render(<App />);
    expect(screen.getByTestId('small-screen-notice').textContent).toContain(
      'Linkly Canvas는 데스크톱 화면(폭 768px 이상)에서 사용할 수 있습니다',
    );
    expect(screen.queryByTestId('editor-shell')).toBeNull();
  });

  it('switches between the two when the viewport crosses 768px', () => {
    const setWide = stubMatchMedia(true);
    render(<App />);
    act(() => setWide(false));
    expect(screen.getByTestId('small-screen-notice')).toBeTruthy();
    act(() => setWide(true));
    expect(screen.getByTestId('editor-shell')).toBeTruthy();
  });

  it('falls back to the editor when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined);
    render(<App />);
    expect(screen.getByTestId('editor-shell')).toBeTruthy();
  });
});

describe('mount', () => {
  it('throws a descriptive error when the #root element is missing', () => {
    expect(() => mount(null)).toThrow('Editor mount point #root was not found');
  });

  it('renders the editor into the given element', () => {
    const container = document.createElement('div');
    document.body.append(container);
    let root: ReturnType<typeof mount> | undefined;
    act(() => {
      root = mount(container);
    });
    expect(container.querySelector('h1')?.textContent).toBe('Linkly Canvas');
    act(() => root?.unmount());
    container.remove();
  });
});
