import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/style entry', () => {
  it('exports PACKAGE_NAME equal to the package.json name', () => {
    expect(entry.PACKAGE_NAME).toBe('@linkly/style');
    expect(entry.PACKAGE_NAME).toBe(pkg.name);
  });

  it('returns undefined for an export that does not exist', () => {
    expect((entry as Record<string, unknown>)['doesNotExist']).toBeUndefined();
  });

  it('keeps the skeleton contract: PACKAGE_NAME export, scoped name, source entry', () => {
    expect(entry).toHaveProperty('PACKAGE_NAME', pkg.name);
    expect(pkg.name).toMatch(/^@linkly\/[a-z]+(-[a-z]+)*$/);
    expect(pkg.exports['.']).toBe('./src/index.ts');
  });

  it('exports exactly the public API from the T1.2 table', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'BASE_CSS',
      'BREAKPOINTS',
      'PACKAGE_NAME',
      'StyleError',
      'compileDocumentCss',
      'compileNodeCss',
      'cssVarName',
      // T4.9: packages/registry writes one token's value into a pack's CSS variables
      'tokenValueToCss',
      'tokensToCss',
    ]);
  });

  it('exports BASE_CSS: border-box sizing for every element, and the body the canvas and app share', () => {
    expect(entry.BASE_CSS).toBe(
      [
        '*, *::before, *::after {',
        '  box-sizing: border-box;',
        '}',
        '',
        'body {',
        '  margin: 0;',
        '  background: #fff;',
        "  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;",
        '}',
        '',
      ].join('\n'),
    );
  });

  it('throws the exported StyleError class', () => {
    expect(() => entry.cssVarName('Bad')).toThrow(entry.StyleError);
  });
});
