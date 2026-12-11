import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { staticPaletteSource } from '../palette/paletteSource';
import { EditorStoreProvider } from '../store';
import { installKeymap } from './keymap';
import { LeftPanel, type LeftPanelHandle } from './LeftPanel';
import { LEFT_PANEL_COLLAPSED_KEY } from './leftPanelStorage';

let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  uninstall = null;
});

/** The panel with the editor keymap wired to it, as EditorShell does. */
const renderPanel = () => {
  const ref = createRef<LeftPanelHandle>();
  // The layer tab reads the document, so the panel needs a store (T1.11).
  const view = render(<LeftPanel ref={ref} paletteSource={staticPaletteSource} />, {
    wrapper: EditorStoreProvider,
  });
  uninstall = installKeymap(window, () => ({ togglePanel: () => ref.current?.toggle() }));
  return view;
};
const toggle = () => screen.getByRole('button', { name: /^도구 모음 (접기|펼치기)$/ });
const search = () => screen.getByLabelText('컴포넌트 검색') as HTMLInputElement;
const itemNames = () => screen.queryAllByTestId('palette-item').map((item) => item.textContent);
/** In the DOM and not inside a `hidden` ancestor (hidden tab panels stay mounted). */
const isShown = (element: HTMLElement) => element.closest('[hidden]') === null;
const blockStorage = () => {
  const denied = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
};

describe('LeftPanel collapse', () => {
  it('starts expanded and collapses with the button, saving the state', async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe('도구 모음 접기');
    expect(screen.getByRole('tablist')).toBeTruthy();

    await user.click(toggle());

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('도구 모음 펼치기');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('button', { name: '레이어' })).toBeTruthy();
    expect(window.localStorage.getItem(LEFT_PANEL_COLLAPSED_KEY)).toBe('true');

    await user.click(toggle());

    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(window.localStorage.getItem(LEFT_PANEL_COLLAPSED_KEY)).toBe('false');
  });

  it('toggles with ⌘\\ and Ctrl+\\, and ignores a bare backslash', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.keyboard('{Meta>}\\{/Meta}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');

    await user.keyboard('{Control>}\\{/Control}');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    await user.keyboard('\\');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('toggles with ⌘ and the backslash key when a Korean layout reports ₩', () => {
    renderPanel();
    fireEvent.keyDown(window, { key: '₩', code: 'Backslash', metaKey: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('moves focus to the toggle when the shortcut hides the focused search box', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByLabelText('컴포넌트 검색'));

    await user.keyboard('{Control>}\\{/Control}');

    expect(screen.queryByLabelText('컴포넌트 검색')).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it('leaves focus alone when nothing was focused, and ignores a held-down shortcut', () => {
    renderPanel();
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true, repeat: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the search text, its results and the selected tab after collapsing and expanding', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(search(), 'tex');
    expect(itemNames()).toEqual(['Text', 'Textarea']);

    await user.click(toggle());
    expect(screen.queryByLabelText('컴포넌트 검색')).toBeNull();
    await user.click(toggle());

    expect(search().value).toBe('tex');
    expect(itemNames()).toEqual(['Text', 'Textarea']);

    await user.click(screen.getByRole('tab', { name: '레이어' }));
    await user.keyboard('{Control>}\\{/Control}');
    await user.keyboard('{Control>}\\{/Control}');

    expect(screen.getByRole('tab', { name: '레이어' }).getAttribute('aria-selected')).toBe('true');
    expect(isShown(screen.getByTestId('layers-empty'))).toBe(true);
  });

  it('restores the collapsed state saved by an earlier visit', () => {
    window.localStorage.setItem(LEFT_PANEL_COLLAPSED_KEY, 'true');
    renderPanel();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('renders expanded and still toggles when storage throws on every call', async () => {
    blockStorage();
    const user = userEvent.setup();
    renderPanel();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    await user.click(toggle());

    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('renders expanded when reading window.localStorage itself throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    renderPanel();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('tablist')).toBeTruthy();
  });

  it.each(['TRUE', '1', 'yes', '', ' true', '{"collapsed":true}'])(
    'treats the stored value %j as expanded',
    (stored) => {
      window.localStorage.setItem(LEFT_PANEL_COLLAPSED_KEY, stored);
      renderPanel();
      expect(toggle().getAttribute('aria-expanded')).toBe('true');
    },
  );

  it('opens the chosen tab and focuses it when a rail button is clicked', async () => {
    window.localStorage.setItem(LEFT_PANEL_COLLAPSED_KEY, 'true');
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole('button', { name: '기록' }));

    const historyTab = screen.getByRole('tab', { name: '기록' });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(historyTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(historyTab);
    expect(screen.getByTestId('history-empty')).toBeTruthy();
  });
});

describe('LeftPanel tabs', () => {
  it('moves between tabs with arrow keys, wrapping at the ends', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('tab', { name: '도구' }));
    expect(isShown(search())).toBe(true);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '레이어' }));
    expect(isShown(screen.getByTestId('layers-empty'))).toBe(true);

    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '토큰' }));
    expect(isShown(screen.getByTestId('tokens-empty'))).toBe(true);

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '도구' }));

    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '기록' }));
    expect(isShown(screen.getByTestId('history-empty'))).toBe(true);
    expect(isShown(screen.getByTestId('layers-empty'))).toBe(false);
  });

  it('points each tab at an existing tab panel that is labelled by that same tab', () => {
    renderPanel();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['도구', '레이어', '기록', '토큰']);
    for (const tab of tabs) {
      expect(tab.id).not.toBe('');
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
    }
  });

  it('keeps only the selected tab in the tab order and its panel visible', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('tab', { name: '레이어' }));

    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1]);
    const layersPanel = screen.getByRole('tabpanel', { name: '레이어' });
    expect(layersPanel.hidden).toBe(false);
    // Hidden panels are left out of the accessibility tree.
    expect(screen.queryByRole('tabpanel', { name: '도구' })).toBeNull();
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  });

  it('keeps the selected tab, its panel and focus when Enter or a letter is pressed on it', async () => {
    const user = userEvent.setup();
    renderPanel();
    const layers = screen.getByRole('tab', { name: '레이어' });
    await user.click(layers);

    await user.keyboard('{Enter}x');

    expect(layers.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(layers);
    expect(isShown(screen.getByTestId('layers-empty'))).toBe(true);
    expect(isShown(search())).toBe(false);
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1]);
  });

  it('marks only the active tab with aria-current on the collapsed rail', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('tab', { name: '기록' }));
    await user.click(toggle());

    const current = screen
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-current') === 'true')
      .map((button) => button.getAttribute('aria-label'));
    expect(current).toEqual(['기록']);
  });
});
