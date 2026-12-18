import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/importer entry', () => {
  it('exports PACKAGE_NAME equal to the package.json name', () => {
    expect(entry.PACKAGE_NAME).toBe('@linkly/importer');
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

  it('exports discover', () => {
    expect(typeof entry.discover).toBe('function');
  });

  it('exports collectSources and its error class (T4.4a)', () => {
    expect(typeof entry.collectSources).toBe('function');
    expect(
      new entry.SourceCollectError('UNKNOWN_DEPENDENCY', { file: 'a.ts', package: 'x' }),
    ).toBeInstanceOf(Error);
  });
});
