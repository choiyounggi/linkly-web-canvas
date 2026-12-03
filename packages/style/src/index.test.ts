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
      'tokensToCss',
    ]);
  });

  it('exports BASE_CSS: border-box sizing for every element and pseudo-element', () => {
    expect(entry.BASE_CSS).toBe('*, *::before, *::after {\n  box-sizing: border-box;\n}\n');
  });

  it('throws the exported StyleError class', () => {
    expect(() => entry.cssVarName('Bad')).toThrow(entry.StyleError);
  });
});
