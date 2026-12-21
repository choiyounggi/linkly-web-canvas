import type { PropSpec } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { requiredDefault } from './props';

describe('requiredDefault', () => {
  it('uses the prop name for text, the first option for enum and false for boolean', () => {
    expect(requiredDefault({ type: 'text' }, 'label')).toEqual({ type: 'text', default: 'label' });
    expect(requiredDefault({ type: 'enum', options: ['ok', 'warn'] }, 'status')).toEqual({
      type: 'enum',
      options: ['ok', 'warn'],
      default: 'ok',
    });
    expect(requiredDefault({ type: 'boolean' }, 'open')).toEqual({
      type: 'boolean',
      default: false,
    });
  });

  it('starts a number at min when there is one', () => {
    expect(requiredDefault({ type: 'number', min: 5 }, 'n')).toEqual({
      type: 'number',
      min: 5,
      default: 5,
    });
    expect(requiredDefault({ type: 'number', min: -3, max: 10 }, 'n')).toEqual({
      type: 'number',
      min: -3,
      max: 10,
      default: -3,
    });
  });

  it('starts a number at 0, or at max when max is below 0', () => {
    expect(requiredDefault({ type: 'number' }, 'n')).toEqual({ type: 'number', default: 0 });
    expect(requiredDefault({ type: 'number', max: 7 }, 'n')).toEqual({
      type: 'number',
      max: 7,
      default: 0,
    });
    expect(requiredDefault({ type: 'number', max: -2 }, 'n')).toEqual({
      type: 'number',
      max: -2,
      default: -2,
    });
  });

  it('keeps a default that is already there, falsy ones included', () => {
    const cases: PropSpec[] = [
      { type: 'text', default: '' },
      { type: 'enum', options: ['a', 'b'], default: 'b' },
      { type: 'boolean', default: true },
      { type: 'number', min: 1, default: 4 },
      { type: 'number', default: 0 },
    ];
    for (const spec of cases) expect(requiredDefault(spec, 'x')).toBe(spec);
  });

  it('adds nothing to slot, event and data specs (they have no default)', () => {
    const cases: PropSpec[] = [
      { type: 'slot' },
      { type: 'event', signature: '() => void' },
      { type: 'data', shape: 'array' },
    ];
    for (const spec of cases) expect(requiredDefault(spec, 'x')).toBe(spec);
  });

  it('adds nothing to an enum with no options (boundary)', () => {
    expect(requiredDefault({ type: 'enum', options: [] }, 'x')).toEqual({
      type: 'enum',
      options: [],
    });
  });
});
