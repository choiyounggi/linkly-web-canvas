import { describe, expect, it } from 'vitest';
import { filterPalette, staticPaletteSource, type PaletteEntry } from './paletteSource';

const names = (groups: ReturnType<typeof filterPalette>) =>
  groups.flatMap((group) => group.entries.map((entry) => entry.name));

describe('staticPaletteSource', () => {
  it('lists the 15 planned components in four categories, in plan order', () => {
    const entries = staticPaletteSource.list();
    expect(entries).toHaveLength(15);
    expect(filterPalette(entries, '').map((group) => group.category)).toEqual([
      '레이아웃',
      '기본',
      '폼',
      '데이터',
    ]);
    expect(names(filterPalette(entries, ''))).toEqual([
      'Frame',
      'Stack',
      'Grid',
      'Text',
      'Heading',
      'Image',
      'Button',
      'Link',
      'Input',
      'Textarea',
      'Select',
      'Checkbox',
      'Table',
      'Card',
      'List',
    ]);
  });

  it('returns a fresh copy, so a caller mutating the list cannot change the next call', () => {
    const first = staticPaletteSource.list();
    first.pop();
    const entry = first[0];
    if (entry) entry.name = 'Changed';
    expect(staticPaletteSource.list()).toHaveLength(15);
    expect(staticPaletteSource.list()[0]?.name).toBe('Frame');
  });

  it('gives every entry a unique id', () => {
    const ids = staticPaletteSource.list().map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('filterPalette', () => {
  const entries = staticPaletteSource.list();

  it('keeps entries whose name contains the query, grouped by category', () => {
    expect(filterPalette(entries, 'ta')).toEqual([
      { category: '레이아웃', entries: [{ id: 'stack', name: 'Stack', category: '레이아웃' }] },
      {
        category: '폼',
        entries: [{ id: 'textarea', name: 'Textarea', category: '폼' }],
      },
      { category: '데이터', entries: [{ id: 'table', name: 'Table', category: '데이터' }] },
    ]);
  });

  it('ignores case and outer spaces', () => {
    expect(names(filterPalette(entries, '  BUTTON '))).toEqual(['Button']);
    expect(names(filterPalette(entries, 'heAD'))).toEqual(['Heading']);
  });

  it('returns no groups when nothing matches, including regex-like input', () => {
    expect(filterPalette(entries, 'zzz')).toEqual([]);
    expect(filterPalette(entries, '(.*')).toEqual([]);
  });

  it('keeps everything for an empty or whitespace-only query', () => {
    expect(names(filterPalette(entries, ''))).toHaveLength(15);
    expect(names(filterPalette(entries, '   '))).toHaveLength(15);
  });

  it('returns no groups for an empty entry list', () => {
    const none: PaletteEntry[] = [];
    expect(filterPalette(none, '')).toEqual([]);
  });
});
