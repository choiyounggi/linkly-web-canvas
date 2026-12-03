import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { staticPaletteSource } from '../palette/paletteSource';
import { EditorShell } from './EditorShell';

const label = () => screen.getByTestId('canvas-label').textContent;
const radio = (name: string) => screen.getByRole('radio', { name });

describe('EditorShell', () => {
  it('shows the top bar, panels and their empty states', () => {
    render(<EditorShell />);
    expect(screen.getByRole('heading', { level: 1, name: 'Linkly Canvas' })).toBeTruthy();
    expect(screen.getByTestId('canvas-empty')).toBeTruthy();
    expect(screen.getByTestId('inspector-empty')).toBeTruthy();
    expect(screen.getAllByTestId('palette-item')).toHaveLength(staticPaletteSource.list().length);
  });

  it('changes the canvas label when another breakpoint is picked', async () => {
    const user = userEvent.setup();
    render(<EditorShell />);
    expect(label()).toBe('Desktop · 1440px');
    expect(radio('Desktop').getAttribute('aria-checked')).toBe('true');

    await user.click(radio('Tablet'));
    expect(label()).toBe('Tablet · 768px');
    expect(radio('Tablet').getAttribute('aria-checked')).toBe('true');
    expect(radio('Desktop').getAttribute('aria-checked')).toBe('false');

    await user.click(radio('Mobile'));
    expect(label()).toBe('Mobile · 375px');
  });

  it('moves the breakpoint with arrow keys and wraps from the last to the first', async () => {
    const user = userEvent.setup();
    render(<EditorShell />);
    await user.click(radio('Mobile'));

    await user.keyboard('{ArrowRight}');
    expect(label()).toBe('Desktop · 1440px');
    expect(document.activeElement).toBe(radio('Desktop'));

    await user.keyboard('{ArrowLeft}');
    expect(label()).toBe('Mobile · 375px');
  });

  it('keeps the breakpoint when a non-arrow key is pressed', async () => {
    const user = userEvent.setup();
    render(<EditorShell />);
    await user.click(radio('Tablet'));
    await user.keyboard('{Enter}');
    expect(label()).toBe('Tablet · 768px');
  });

  it('shows the code and export buttons disabled with a "준비 중" hint', () => {
    render(<EditorShell />);
    for (const name of ['코드 보기', '내보내기']) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('준비 중');
    }
  });

  it('shows the palette empty state when given an empty palette source', () => {
    render(<EditorShell paletteSource={{ list: () => [] }} />);
    expect(screen.getByTestId('palette-empty')).toBeTruthy();
    expect(screen.queryAllByTestId('palette-item')).toEqual([]);
  });
});
