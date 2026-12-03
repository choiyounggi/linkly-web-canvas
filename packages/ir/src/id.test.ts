import { describe, expect, it } from 'vitest';
import { createId, createSequentialIdGenerator } from './id';

describe('createId', () => {
  it('returns prefix + "_" + 12 hex digits', () => {
    expect(createId('n')).toMatch(/^n_[0-9a-f]{12}$/);
    expect(createId('page')).toMatch(/^page_[0-9a-f]{12}$/);
  });

  it('does not repeat across 10 000 calls', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => createId('n')));
    expect(ids.size).toBe(10_000);
  });

  it.each(['', 'N', '1n', 'n_', 'n-x'])('rejects the prefix %j', (prefix) => {
    expect(() => createId(prefix)).toThrow(TypeError);
  });
});

describe('createSequentialIdGenerator', () => {
  it('counts per prefix from 1', () => {
    const next = createSequentialIdGenerator();
    expect([next('n'), next('n'), next('p'), next('n')]).toEqual(['n_1', 'n_2', 'p_1', 'n_3']);
  });

  it('gives independent generators the same sequence', () => {
    const a = createSequentialIdGenerator();
    const b = createSequentialIdGenerator();
    expect([a('n'), a('n')]).toEqual([b('n'), b('n')]);
  });

  it('rejects an empty prefix', () => {
    expect(() => createSequentialIdGenerator()('')).toThrow(TypeError);
  });
});
