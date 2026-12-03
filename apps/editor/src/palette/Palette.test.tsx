import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Palette, PALETTE_QUERY_MAX_LENGTH } from './Palette';
import { staticPaletteSource, type PaletteSource } from './paletteSource';

const itemNames = () => screen.queryAllByTestId('palette-item').map((item) => item.textContent);
const search = () => screen.getByLabelText('컴포넌트 검색');

describe('Palette', () => {
  it('shows every component grouped under its category heading', () => {
    render(<Palette source={staticPaletteSource} />);
    expect(itemNames()).toHaveLength(15);
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      '레이아웃',
      '기본',
      '폼',
      '데이터',
    ]);
    expect(screen.getByRole('region', { name: '폼' }).textContent).toContain('Checkbox');
    expect(screen.queryByTestId('palette-empty')).toBeNull();
  });

  it('filters by part of a name, ignoring case', async () => {
    const user = userEvent.setup();
    render(<Palette source={staticPaletteSource} />);

    await user.type(search(), 'TEXT');
    expect(itemNames()).toEqual(['Text', 'Textarea']);

    await user.clear(search());
    await user.type(search(), 'ut');
    expect(itemNames()).toEqual(['Button', 'Input']);
    expect(screen.queryByRole('region', { name: '레이아웃' })).toBeNull();
  });

  it('shows the empty state when no component matches, and recovers when cleared', async () => {
    const user = userEvent.setup();
    render(<Palette source={staticPaletteSource} />);

    await user.type(search(), 'Carousel');
    expect(itemNames()).toEqual([]);
    expect(screen.getByTestId('palette-empty').textContent).toContain('검색 결과가 없습니다');

    await user.clear(search());
    expect(itemNames()).toHaveLength(15);
    expect(screen.queryByTestId('palette-empty')).toBeNull();
  });

  it('shows everything for a whitespace-only query', async () => {
    const user = userEvent.setup();
    render(<Palette source={staticPaletteSource} />);
    await user.type(search(), '   ');
    expect(itemNames()).toHaveLength(15);
  });

  it('caps the query length', async () => {
    const user = userEvent.setup();
    render(<Palette source={staticPaletteSource} />);
    await user.type(search(), 'x'.repeat(PALETTE_QUERY_MAX_LENGTH + 10));
    expect((search() as HTMLInputElement).value).toHaveLength(PALETTE_QUERY_MAX_LENGTH);
  });

  it('says there are no components when the source is empty', () => {
    const empty: PaletteSource = { list: () => [] };
    render(<Palette source={empty} />);
    expect(screen.getByTestId('palette-empty').textContent).toContain(
      '사용할 수 있는 컴포넌트가 없습니다',
    );
  });

  it('does nothing yet when an item is clicked', async () => {
    const user = userEvent.setup();
    render(<Palette source={staticPaletteSource} />);
    await user.click(screen.getByRole('button', { name: 'Button' }));
    expect(itemNames()).toHaveLength(15);
    expect(screen.getByRole('button', { name: 'Button' }).getAttribute('type')).toBe('button');
  });
});
