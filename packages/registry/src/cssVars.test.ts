import type { TokenValue } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { packCssVars } from './cssVars';
import type { ComponentPack } from './types';

const PACK: Pick<ComponentPack, 'cssVars'> = {
  cssVars: {
    '--primary': { token: 'color.primary', type: 'color' },
    '--radius': { token: 'radius.md', type: 'number' },
    '--font': { token: 'font.body', type: 'string' },
  },
};

const TOKENS: Record<string, TokenValue> = {
  'color.primary': { type: 'color', value: '#3366ff' },
  'radius.md': { type: 'number', value: 8, unit: 'px' },
  'font.body': { type: 'string', value: 'Inter, sans-serif' },
};

describe('packCssVars', () => {
  it('writes the tokens own values, not var() references, in the order of cssVars', () => {
    expect(packCssVars(PACK, TOKENS)).toBe(
      ':root:root {\n  --primary: #3366ff;\n  --radius: 8px;\n  --font: Inter, sans-serif;\n}\n',
    );
  });

  it("is '' with no tokens, no cssVars or no token the pack takes (boundary)", () => {
    expect(packCssVars(PACK, {})).toBe('');
    expect(packCssVars({}, TOKENS)).toBe('');
    expect(packCssVars({ cssVars: {} }, TOKENS)).toBe('');
    expect(packCssVars(PACK, { 'color.other': { type: 'color', value: '#000' } })).toBe('');
  });

  it.each<[string, TokenValue]>([
    ['of another type', { type: 'number', value: 3, unit: 'px' }],
    ['of another type with text that looks right', { type: 'string', value: '#3366ff' }],
    ['a color buildTheme refuses', { type: 'color', value: 'var(--color-secondary)' }],
  ])('leaves out only the variable whose token is %s (error)', (_case, value) => {
    const css = packCssVars(PACK, { ...TOKENS, 'color.primary': value });
    expect(css).not.toContain('--primary');
    expect(css).toContain('--radius: 8px;');
    expect(css).toContain('--font: Inter, sans-serif;');
  });

  it('leaves out text that would end the declaration (error)', () => {
    const css = packCssVars(PACK, {
      ...TOKENS,
      'font.body': { type: 'string', value: 'x; } body { display: none' },
    });
    expect(css).toBe(':root:root {\n  --primary: #3366ff;\n  --radius: 8px;\n}\n');
  });

  it.each([8, 0])('leaves out only a number without the unit px (%d)', (value) => {
    const css = packCssVars(PACK, {
      ...TOKENS,
      'radius.md': { type: 'number', value, unit: 'none' },
    });
    expect(css).toBe(':root:root {\n  --primary: #3366ff;\n  --font: Inter, sans-serif;\n}\n');
  });

  it('does not read a token from the prototype, even one that fits', () => {
    const pack = { cssVars: { '--x': { token: 'constructor', type: 'string' as const } } };
    expect(packCssVars(pack, {})).toBe('');
    const inherited = Object.create({
      'color.primary': { type: 'color', value: '#ff0000' },
    }) as Record<string, TokenValue>;
    expect(inherited['color.primary']).toBeDefined();
    expect(packCssVars(PACK, inherited)).toBe('');
  });
});
