import type { InteractionState } from '@linkly/ir';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StateTabs } from './StateTabs';

function setup(value: InteractionState | null, blocked: string | null) {
  const onChange = vi.fn();
  render(
    <StateTabs value={value} onChange={onChange} blocked={blocked}>
      <p>panel</p>
    </StateTabs>,
  );
  return { onChange, user: userEvent.setup() };
}

describe('StateTabs', () => {
  it('reports a clicked or arrowed-to state', async () => {
    const { onChange, user } = setup(null, null);
    await user.click(screen.getByRole('tab', { name: '누름' }));
    expect(onChange).toHaveBeenLastCalledWith('active');
    screen.getByRole('tab', { name: '기본' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('disabled');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('does not report the tab that is already selected', async () => {
    const { onChange, user } = setup('hover', null);
    await user.click(screen.getByRole('tab', { name: '마우스 올림' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('never reports a change while blocked, by click or by key, but still moves focus', async () => {
    const { onChange, user } = setup(null, '상태 스타일은 Desktop에서 고칩니다');
    const hover = screen.getByRole('tab', { name: '마우스 올림' });
    expect(hover.getAttribute('aria-disabled')).toBe('true');
    await user.click(hover);
    screen.getByRole('tab', { name: '기본' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(hover);
    await user.keyboard('{End}');
    await user.keyboard('{Home}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('state-tabs-blocked').textContent).toBe(
      '상태 스타일은 Desktop에서 고칩니다',
    );
  });
});
