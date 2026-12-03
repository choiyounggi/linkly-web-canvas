export const LEFT_PANEL_COLLAPSED_KEY = 'linkly.editor.leftPanelCollapsed';

/**
 * Reads the saved collapsed state. Anything other than the exact string
 * "true" — a missing key, another value, or storage that throws (private
 * mode, blocked site data) — means expanded.
 */
export function readLeftPanelCollapsed(): boolean {
  try {
    return window.localStorage.getItem(LEFT_PANEL_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Saves the collapsed state; a storage failure is ignored on purpose. */
export function writeLeftPanelCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(LEFT_PANEL_COLLAPSED_KEY, String(collapsed));
  } catch {
    // Storage unavailable: the state still works for this page load.
  }
}
