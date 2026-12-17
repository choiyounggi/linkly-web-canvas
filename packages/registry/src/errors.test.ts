import { describe, expect, it } from 'vitest';
import { REGISTRY_ERROR_CODES, RegistryError } from './errors';

describe('RegistryError', () => {
  it('is an Error with a code, a name and the code in its message', () => {
    const error = new RegistryError('DUPLICATE_PACK', 'mui');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('DUPLICATE_PACK');
    expect(error.name).toBe('RegistryError');
    expect(error.message).toBe('DUPLICATE_PACK: mui');
  });

  it('can be thrown and caught by code', () => {
    expect(() => {
      throw new RegistryError('COMPONENT_NOT_FOUND', 'x');
    }).toThrow(expect.objectContaining({ code: 'COMPONENT_NOT_FOUND' }));
  });

  it('accepts an empty message', () => {
    expect(new RegistryError('INVALID_PACK', '').message).toBe('INVALID_PACK: ');
  });

  it('lists exactly the five codes from the plan plus the theme token code', () => {
    expect([...REGISTRY_ERROR_CODES].sort()).toEqual(
      [
        'INVALID_MANIFEST',
        'INVALID_PACK',
        'DUPLICATE_PACK',
        'DUPLICATE_COMPONENT',
        'COMPONENT_NOT_FOUND',
        'INVALID_THEME_TOKEN',
      ].sort(),
    );
  });
});
