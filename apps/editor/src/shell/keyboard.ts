/**
 * Next index for arrow-key movement inside a tablist or radio group, wrapping
 * at both ends. Returns null for keys that do not move.
 */
export function rovingIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

type ShortcutKey = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>;

/**
 * ⌘\ or Ctrl+\ toggles the left panel. `code` is checked as well as `key`
 * because the same physical key types "₩" on a Korean layout.
 */
export function isTogglePanelShortcut(event: ShortcutKey): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.code === 'Backslash' || event.key === '\\';
}

export function togglePanelShortcutLabel(platform: string): string {
  return /Mac|iPhone|iPad/.test(platform) ? '⌘\\' : 'Ctrl+\\';
}
