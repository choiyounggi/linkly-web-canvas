import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { mount } from './mount';

describe('editor shell', () => {
  it('renders the "Linkly Canvas" heading', () => {
    expect(renderToString(<App />)).toBe('<h1>Linkly Canvas</h1>');
  });

  it('throws a descriptive error when the #root element is missing', () => {
    expect(() => mount(null)).toThrow('Editor mount point #root was not found');
  });

  it('shows the product name exactly once', () => {
    const html = renderToString(<App />);
    expect(html.split('Linkly Canvas')).toHaveLength(2);
  });
});
