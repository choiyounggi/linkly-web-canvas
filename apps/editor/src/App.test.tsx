import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { mount } from './mount';
import { stubViewportWidth } from './test/matchMedia';

const editorShown = () => {
  const editor = screen.queryByTestId('editor-shell');
  const notice = screen.queryByTestId('small-screen-notice');
  // Exactly one of the two is on screen.
  expect(editor === null).not.toBe(notice === null);
  return editor !== null;
};

describe('App', () => {
  it.each([
    [767, false],
    [768, true],
    [1440, true],
  ])('at width %i shows the editor: %s', (width, expected) => {
    stubViewportWidth(width);
    render(<App />);
    expect(editorShown()).toBe(expected);
  });

  it('shows only the small-screen notice below 768px', () => {
    stubViewportWidth(375);
    render(<App />);
    expect(screen.getByTestId('small-screen-notice')).toBeTruthy();
    expect(screen.queryByTestId('editor-shell')).toBeNull();
  });

  it('switches between the two when the viewport crosses 768px', () => {
    const viewport = stubViewportWidth(1024);
    render(<App />);
    act(() => viewport.setWidth(767));
    expect(editorShown()).toBe(false);
    act(() => viewport.setWidth(768));
    expect(editorShown()).toBe(true);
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
