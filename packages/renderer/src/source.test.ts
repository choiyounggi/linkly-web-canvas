import { createEmptyDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { createDocumentSource } from './source';

const ids = () => {
  let n = 0;
  return (prefix: string) => `${prefix}${++n}`;
};

describe('createDocumentSource', () => {
  it('returns the latest document and notifies subscribers on change', () => {
    const first = createEmptyDocument({ idGenerator: ids() });
    const second = createEmptyDocument({ idGenerator: ids() });
    const source = createDocumentSource(first);
    const listener = vi.fn();
    source.subscribe(listener);
    expect(source.getSnapshot()).toBe(first);
    source.setDocument(second);
    expect(source.getSnapshot()).toBe(second);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('runs every listener even if one throws, then rethrows the first error', () => {
    const source = createDocumentSource(createEmptyDocument({ idGenerator: ids() }));
    const after = vi.fn();
    source.subscribe(() => {
      throw new Error('first');
    });
    source.subscribe(() => {
      throw new Error('second');
    });
    source.subscribe(after);
    const next = createEmptyDocument({ idGenerator: ids() });
    expect(() => source.setDocument(next)).toThrow('first');
    expect(after).toHaveBeenCalledTimes(1);
    expect(source.getSnapshot()).toBe(next);
  });

  it('does not notify for the same document, and stops only the unsubscribed call', () => {
    const doc = createEmptyDocument({ idGenerator: ids() });
    const source = createDocumentSource(doc);
    const listener = vi.fn();
    const stopFirst = source.subscribe(listener);
    source.subscribe(listener);
    source.setDocument(doc);
    expect(listener).not.toHaveBeenCalled();
    stopFirst();
    stopFirst();
    source.setDocument(createEmptyDocument({ idGenerator: ids() }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
