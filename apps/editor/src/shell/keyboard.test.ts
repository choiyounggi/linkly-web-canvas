import { describe, expect, it } from 'vitest';
import { isTogglePanelShortcut, rovingIndex, togglePanelShortcutLabel } from './keyboard';

describe('rovingIndex', () => {
  it('moves forward and backward with arrow keys', () => {
    expect(rovingIndex('ArrowRight', 0, 3)).toBe(1);
    expect(rovingIndex('ArrowDown', 1, 3)).toBe(2);
    expect(rovingIndex('ArrowLeft', 2, 3)).toBe(1);
    expect(rovingIndex('ArrowUp', 1, 3)).toBe(0);
  });

  it('wraps at both ends and jumps with Home and End', () => {
    expect(rovingIndex('ArrowRight', 2, 3)).toBe(0);
    expect(rovingIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(rovingIndex('Home', 2, 3)).toBe(0);
    expect(rovingIndex('End', 0, 3)).toBe(2);
  });

  it('returns null for other keys and for an empty group', () => {
    expect(rovingIndex('Enter', 0, 3)).toBeNull();
    expect(rovingIndex('a', 0, 3)).toBeNull();
    expect(rovingIndex('ArrowRight', 0, 0)).toBeNull();
  });
});

const key = (overrides: Partial<Parameters<typeof isTogglePanelShortcut>[0]>) => ({
  key: '\\',
  code: 'Backslash',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});

describe('isTogglePanelShortcut', () => {
  it('accepts ⌘\\ and Ctrl+\\', () => {
    expect(isTogglePanelShortcut(key({ metaKey: true }))).toBe(true);
    expect(isTogglePanelShortcut(key({ ctrlKey: true }))).toBe(true);
  });

  it('accepts the same key on a Korean layout, where it types ₩', () => {
    expect(isTogglePanelShortcut(key({ metaKey: true, key: '₩' }))).toBe(true);
  });

  it('rejects a bare backslash, extra modifiers, and other keys', () => {
    expect(isTogglePanelShortcut(key({}))).toBe(false);
    expect(isTogglePanelShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isTogglePanelShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isTogglePanelShortcut(key({ metaKey: true, key: 'b', code: 'KeyB' }))).toBe(false);
  });
});

describe('togglePanelShortcutLabel', () => {
  it('shows ⌘\\ on Apple platforms and Ctrl+\\ elsewhere, including an empty platform', () => {
    expect(togglePanelShortcutLabel('MacIntel')).toBe('⌘\\');
    expect(togglePanelShortcutLabel('Win32')).toBe('Ctrl+\\');
    expect(togglePanelShortcutLabel('')).toBe('Ctrl+\\');
  });
});
