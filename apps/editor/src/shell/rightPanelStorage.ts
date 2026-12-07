export const RIGHT_PANEL_TAB_KEY = 'linkly.editor.rightPanelTab';

export type RightPanelTab = 'props' | 'code';

/**
 * Reads the saved tab. Anything other than the exact string "code" — a
 * missing key, another value, or storage that throws (private mode, blocked
 * site data) — means the property tab.
 */
export function readRightPanelTab(): RightPanelTab {
  try {
    return window.localStorage.getItem(RIGHT_PANEL_TAB_KEY) === 'code' ? 'code' : 'props';
  } catch {
    return 'props';
  }
}

/** Saves the tab; a storage failure is ignored on purpose. */
export function writeRightPanelTab(tab: RightPanelTab): void {
  try {
    window.localStorage.setItem(RIGHT_PANEL_TAB_KEY, tab);
  } catch {
    // Storage unavailable: the tab still works for this page load.
  }
}
