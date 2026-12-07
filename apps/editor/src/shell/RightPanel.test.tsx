import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CodegenClient } from '../codeview/codegenClient';
import { EditorStoreProvider } from '../store';
import { RightPanel } from './RightPanel';
import { RIGHT_PANEL_TAB_KEY } from './rightPanelStorage';

function renderPanel() {
  const generate = vi.fn(async () => ({
    id: 1,
    ok: true as const,
    files: [{ path: 'src/App.tsx', content: 'app', kind: 'generated' as const }],
    views: {},
  }));
  const client: CodegenClient = { generate, zip: vi.fn() };
  render(
    <EditorStoreProvider>
      <RightPanel codegenClient={client} codeBlocked={null} />
    </EditorStoreProvider>,
  );
  return { generate };
}

const tab = (name: string) => screen.getByRole('tab', { name });
const panelOf = (name: string) =>
  document.getElementById(tab(name).getAttribute('aria-controls') ?? '') as HTMLElement;

describe('RightPanel', () => {
  it('opens on 속성 with the code tab hidden and wired by aria-controls / aria-labelledby', () => {
    const { generate } = renderPanel();
    expect(tab('속성').getAttribute('aria-selected')).toBe('true');
    expect(tab('코드').getAttribute('aria-selected')).toBe('false');
    expect(tab('코드').tabIndex).toBe(-1);
    expect(panelOf('속성').hidden).toBe(false);
    expect(panelOf('코드').hidden).toBe(true);
    expect(panelOf('코드').getAttribute('aria-labelledby')).toBe(tab('코드').id);
    expect(screen.getByTestId('inspector-empty')).toBeTruthy();
    expect(generate).not.toHaveBeenCalled();
  });

  it('shows the code on 코드, remembers it, and generates', async () => {
    const user = userEvent.setup();
    const { generate } = renderPanel();
    await user.click(tab('코드'));
    expect(panelOf('코드').hidden).toBe(false);
    expect(panelOf('속성').hidden).toBe(true);
    expect(window.localStorage.getItem(RIGHT_PANEL_TAB_KEY)).toBe('code');
    await waitFor(() => expect(screen.getByTestId('codeview-content').textContent).toBe('app'));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('moves between the tabs with the arrow keys, wrapping around', async () => {
    const user = userEvent.setup();
    renderPanel();
    tab('속성').focus();
    await user.keyboard('{ArrowRight}');
    expect(tab('코드').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('코드'));
    await user.keyboard('{ArrowRight}');
    expect(tab('속성').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowLeft}');
    expect(tab('코드').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Enter}');
    expect(tab('코드').getAttribute('aria-selected')).toBe('true');
  });

  it('reopens the saved tab, and treats any other saved value as 속성', () => {
    window.localStorage.setItem(RIGHT_PANEL_TAB_KEY, 'code');
    const first = render(
      <EditorStoreProvider>
        <RightPanel codegenClient={{ generate: vi.fn(), zip: vi.fn() }} codeBlocked="loading" />
      </EditorStoreProvider>,
    );
    expect(tab('코드').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('codeview-blocked').textContent).toBe('프로젝트를 불러오는 중입니다');
    first.unmount();

    window.localStorage.setItem(RIGHT_PANEL_TAB_KEY, 'history');
    renderPanel();
    expect(tab('속성').getAttribute('aria-selected')).toBe('true');
  });

  it('still switches tabs when storage throws', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    renderPanel();
    expect(tab('속성').getAttribute('aria-selected')).toBe('true');
    await user.click(tab('코드'));
    expect(tab('코드').getAttribute('aria-selected')).toBe('true');
  });
});
