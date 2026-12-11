import { describe, expect, it } from 'vitest';
import { resolveValue } from './values';

const tokens = { 'space.4': { type: 'number', value: 16, unit: 'px' } } as const;
const none = () => undefined;

describe('resolveValue', () => {
  const sample = [{ name: 'Kim' }];

  it('gives a binding’s sample while resolveBinding gives undefined', () => {
    expect(resolveValue({ bind: 'users', sample }, tokens, none)).toBe(sample);
  });

  it('gives resolveBinding’s value over the sample, even a falsy one', () => {
    expect(resolveValue({ bind: 'users', sample }, tokens, () => [{ name: 'Lee' }])).toEqual([
      { name: 'Lee' },
    ]);
    expect(resolveValue({ bind: 'users', sample }, tokens, () => null)).toBeNull();
    expect(resolveValue({ bind: 'users', sample }, tokens, () => 0)).toBe(0);
  });

  it('gives undefined for a binding without a sample, and an empty sample as is', () => {
    expect(resolveValue({ bind: 'users' }, tokens, none)).toBeUndefined();
    expect(resolveValue({ bind: 'users', sample: [] }, tokens, none)).toEqual([]);
  });

  it('treats an object with another key mixed in as a fixed value, not a binding', () => {
    const value = { bind: 'users', sample, extra: 1 };
    expect(resolveValue(value, tokens, () => 'bound')).toBe(value);
    const tokenish = { token: 'space.4', sample };
    expect(resolveValue(tokenish, tokens, none)).toBe(tokenish);
  });

  it('still resolves tokens and passes fixed values through', () => {
    expect(resolveValue({ token: 'space.4' }, tokens, none)).toBe(16);
    expect(resolveValue({ token: 'missing' }, tokens, none)).toBeUndefined();
    expect(resolveValue('plain', tokens, none)).toBe('plain');
  });
});
