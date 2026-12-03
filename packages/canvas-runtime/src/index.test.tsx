import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/canvas-runtime entry', () => {
  it('exports PACKAGE_NAME equal to the package.json name', () => {
    expect(entry.PACKAGE_NAME).toBe('@linkly/canvas-runtime');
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

  it('type-checks JSX (React) and DOM lib types', () => {
    const tag: keyof HTMLElementTagNameMap = 'canvas';
    expect(renderToStaticMarkup(<p data-pkg={entry.PACKAGE_NAME}>{tag}</p>)).toBe(
      '<p data-pkg="@linkly/canvas-runtime">canvas</p>',
    );
  });
});
