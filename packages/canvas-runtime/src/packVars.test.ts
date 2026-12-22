// @vitest-environment jsdom
import type { TokenValue } from '@linkly/ir';
import { afterEach, describe, expect, it } from 'vitest';
import type { LoadedPack } from './packLoader';
import { syncPackVars } from './packVars';

const pack = (id: string, cssVars?: NonNullable<LoadedPack['cssVars']>): LoadedPack => ({
  id,
  ref: { version: '1.0.0', adapter: '1.0.0', sha256: '0'.repeat(64) },
  providers: [],
  ...(cssVars !== undefined && { cssVars }),
});
const ui = pack('ui', { '--primary': { token: 'color.primary', type: 'color' } });
const color = (value: string): Record<string, TokenValue> => ({
  'color.primary': { type: 'color', value },
});

const varStyles = () => [...document.head.querySelectorAll('style[data-lc-pack-vars]')];
const primary = () => getComputedStyle(document.documentElement).getPropertyValue('--primary');
const addPackCss = () => {
  const style = document.createElement('style');
  style.setAttribute('data-lc-pack', 'ui');
  style.textContent = ':root { --primary: black; }';
  document.head.append(style);
};

afterEach(() => {
  document.head.replaceChildren();
});

describe('syncPackVars', () => {
  it('beats the :root of pack.css, whichever of the two styles comes first', () => {
    addPackCss();
    expect(primary()).toBe('black');
    syncPackVars(document, [ui], color('#3366ff'));
    expect(primary()).toBe('#3366ff');

    document.head.replaceChildren();
    syncPackVars(document, [ui], color('#3366ff'));
    addPackCss();
    expect(document.head.lastElementChild?.getAttribute('data-lc-pack')).toBe('ui');
    expect(primary()).toBe('#3366ff');
  });

  it('changes the one style in place when a token changes', () => {
    syncPackVars(document, [ui], color('#3366ff'));
    const [before] = varStyles();
    syncPackVars(document, [ui], color('#ff0000'));
    expect(varStyles()).toEqual([before]);
    expect(before?.getAttribute('data-lc-pack-vars')).toBe('ui');
    expect(primary()).toBe('#ff0000');
  });

  it('removes the style when the pack is gone or its token is, and keeps the others', () => {
    const other = pack('other', { '--gap': { token: 'gap', type: 'number' } });
    const tokens = { ...color('#3366ff'), gap: { type: 'number', value: 4, unit: 'px' } as const };
    syncPackVars(document, [ui, other], tokens);
    expect(varStyles()).toHaveLength(2);
    syncPackVars(document, [other], tokens);
    expect(varStyles().map((s) => s.getAttribute('data-lc-pack-vars'))).toEqual(['other']);
    syncPackVars(document, [other], {});
    expect(varStyles()).toEqual([]);
  });

  it('adds nothing for a pack without cssVars (boundary) or a token of another type (error)', () => {
    syncPackVars(document, [pack('plain')], color('#3366ff'));
    syncPackVars(document, [ui], { 'color.primary': { type: 'string', value: 'x' } });
    expect(varStyles()).toEqual([]);
  });
});
