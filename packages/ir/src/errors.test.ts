import { describe, expect, it } from 'vitest';
import { OP_ERROR_CODES, OpError } from './errors';

describe('OpError', () => {
  it('is an Error with a code, a name and the code in its message', () => {
    const error = new OpError('CYCLE', 'a under b');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(OpError);
    expect(error.code).toBe('CYCLE');
    expect(error.name).toBe('OpError');
    expect(error.message).toBe('CYCLE: a under b');
  });

  it('can be thrown and caught by code', () => {
    expect(() => {
      throw new OpError('TOKEN_IN_USE', 'color.primary');
    }).toThrow(expect.objectContaining({ code: 'TOKEN_IN_USE' }));
  });

  it('accepts an empty message', () => {
    expect(new OpError('INVALID_OP', '').message).toBe('INVALID_OP: ');
  });

  it('lists exactly the nine M1 codes plus the seven local-component, four variant, three token, one responsive-layout, one sample and two pack codes', () => {
    expect([...OP_ERROR_CODES].sort()).toEqual(
      [
        'NODE_NOT_FOUND',
        'PARENT_NOT_FOUND',
        'CYCLE',
        'INDEX_OUT_OF_RANGE',
        'DUPLICATE_ID',
        'ROOT_REMOVAL',
        'TOKEN_NOT_FOUND',
        'TOKEN_IN_USE',
        'INVALID_OP',
        'NOT_SIBLINGS',
        'LOCKED',
        'DUPLICATE_NAME',
        'COMPONENT_CYCLE',
        'COMPONENT_IN_USE',
        'UNKNOWN_INSTANCE_PROP',
        'PROP_TARGET_IN_USE',
        'UNKNOWN_VARIANT',
        'UNKNOWN_VARIANT_VALUE',
        'TOO_MANY_VARIANT_COMBINATIONS',
        'HAS_VARIANT_STYLES',
        'INVALID_TOKEN_NAME',
        'TOKEN_NAME_COLLISION',
        'TOKEN_TYPE_IN_USE',
        'INVALID_RESPONSIVE_LAYOUT',
        'INVALID_SAMPLE',
        'INVALID_PACK_REF',
        'PACK_IN_USE',
      ].sort(),
    );
  });
});
