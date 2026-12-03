import { describe, expect, it } from 'vitest';
import { manifests } from './manifests';
import { UI_KIT_CSS } from './styles';

interface Rule {
  selectors: string[];
  body: string;
}

/** Splits at commas outside parentheses: `:where(.a, .b), .c` → 2 selectors. */
const splitSelectors = (list: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current.trim());
  return parts;
};

/**
 * Parses flat CSS (no at-rules, no nesting) into rules. Throws when braces do
 * not pair up or text is left between rules.
 */
const parseRules = (css: string): Rule[] => {
  const rules: Rule[] = [];
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  while (rest !== '') {
    const match = /^([^{}]+)\{([^{}]*)\}/.exec(rest);
    if (match === null) throw new Error(`cannot parse CSS at: ${rest.slice(0, 40)}`);
    rules.push({ selectors: splitSelectors(match[1] ?? ''), body: match[2] ?? '' });
    rest = rest.slice(match[0].length).trim();
  }
  return rules;
};

describe('UI_KIT_CSS', () => {
  const rules = parseRules(UI_KIT_CSS);

  it('parses into rules whose every selector starts with :where(', () => {
    expect(rules.length).toBeGreaterThan(12);
    for (const { selectors } of rules) {
      for (const selector of selectors) expect(selector).toMatch(/^:where\(.+\)$/s);
    }
  });

  it('styles all 12 components by their lk- class', () => {
    const selectors = rules.flatMap((r) => r.selectors).join(' ');
    for (const name of Object.keys(manifests)) {
      expect(selectors).toMatch(new RegExp(`\\.lk-${name.toLowerCase()}[\\s,):]`));
    }
  });

  it('pairs braces and ends every declaration with ;', () => {
    expect(UI_KIT_CSS.split('{').length).toBe(UI_KIT_CSS.split('}').length);
    for (const { body } of rules) {
      const declarations = body.trim();
      expect(declarations).not.toBe('');
      expect(declarations.endsWith(';')).toBe(true);
      for (const line of declarations.split('\n')) expect(line.trim()).toMatch(/^[a-z-]+: .+;$/);
    }
  });

  it('covers :hover, :focus-visible and :disabled', () => {
    for (const state of [':hover', ':focus-visible', ':disabled']) {
      expect(UI_KIT_CSS).toContain(state);
    }
  });

  it('makes form controls inherit the font, before any component rule', () => {
    const index = rules.findIndex((r) =>
      r.selectors.includes(':where(input, textarea, select, button)'),
    );
    expect(index).toBe(0);
    expect(rules[index]?.body.trim()).toBe('font: inherit;');
  });

  it('uses tokens with a fallback and leaves box-sizing to the renderer', () => {
    expect(UI_KIT_CSS).toContain('var(--color-primary, #2563eb)');
    expect(UI_KIT_CSS).not.toMatch(/var\(--[a-z0-9-]+\)/);
    expect(UI_KIT_CSS).not.toContain('box-sizing');
  });

  it.each([
    ['an unclosed rule', ':where(.lk-a) { color: red;'],
    ['a selector without :where', '.lk-a { color: red; }'],
    ['an empty string', ''],
  ])('the checks catch %s', (_label, css) => {
    const caught = (): void => {
      const parsed = parseRules(css);
      if (parsed.length === 0) throw new Error('no rules');
      for (const { selectors } of parsed) {
        for (const s of selectors) if (!s.startsWith(':where(')) throw new Error(s);
      }
    };
    expect(caught).toThrow();
  });
});
