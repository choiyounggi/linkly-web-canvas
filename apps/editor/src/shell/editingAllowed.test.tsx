import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PersistenceState } from '../persistence';
import { EditingAllowedContext, isEditingAllowed, useEditingAllowed } from './editingAllowed';

const save = (phase: PersistenceState['phase']) => ({ phase }) as PersistenceState;

function Probe() {
  return <p data-testid="probe">{String(useEditingAllowed())}</p>;
}

describe('editing allowed', () => {
  it('allows editing without persistence and once the project is ready', () => {
    expect(isEditingAllowed(null)).toBe(true);
    expect(isEditingAllowed(save('ready'))).toBe(true);
  });

  it('blocks editing while the project loads or after it failed to load', () => {
    expect(isEditingAllowed(save('loading'))).toBe(false);
    expect(isEditingAllowed(save('failed'))).toBe(false);
  });

  it('defaults to allowed outside a provider and follows the nearest provider', () => {
    const { rerender } = render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('true');
    rerender(
      <EditingAllowedContext value={false}>
        <Probe />
      </EditingAllowedContext>,
    );
    expect(screen.getByTestId('probe').textContent).toBe('false');
  });
});
