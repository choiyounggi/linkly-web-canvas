import { describe, expect, it } from 'vitest';
import { freezeData } from './freeze';

describe('freezeData', () => {
  it('returns a deep, frozen copy of plain objects and arrays', () => {
    const input = { a: [1, { b: 2 }], c: { d: 'e' } };
    const result = freezeData(input);
    expect(result).toEqual(input);
    expect(result).not.toBe(input);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.a)).toBe(true);
    expect(Object.isFrozen(result.a[1])).toBe(true);
    expect(Object.isFrozen(result.c)).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);
  });

  it('keeps functions and class instances by reference without freezing them', () => {
    const fn = (): void => {};
    const date = new Date(0);
    const result = freezeData({ fn, date });
    expect(result.fn).toBe(fn);
    expect(result.date).toBe(date);
    expect(Object.isFrozen(fn)).toBe(false);
    expect(Object.isFrozen(date)).toBe(false);
  });

  it('returns primitives, null and empty containers unchanged in value', () => {
    expect(freezeData(null)).toBeNull();
    expect(freezeData(0)).toBe(0);
    expect(freezeData('')).toBe('');
    expect(freezeData([])).toEqual([]);
    expect(Object.isFrozen(freezeData({}))).toBe(true);
  });

  it('allows the same object twice when it does not contain itself', () => {
    const shared = { x: 1 };
    expect(freezeData({ a: shared, b: shared })).toEqual({ a: { x: 1 }, b: { x: 1 } });
  });

  it('throws a TypeError naming the path of a self-reference', () => {
    const cyclic: Record<string, unknown> = { a: {} };
    (cyclic['a'] as Record<string, unknown>)['back'] = cyclic;
    expect(() => freezeData(cyclic, 'props')).toThrow(
      new TypeError('props.a.back: refers to itself'),
    );
  });
});
