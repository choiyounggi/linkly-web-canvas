import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractDialogStore } from '../components/componentActions';
import { installKeymap, resolveKey, type KeymapHandlers } from './keymap';

const key = (init: KeyboardEventInit) => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});

describe('resolveKey', () => {
  it('matches letter shortcuts by code, so a Korean layout works', () => {
    expect(resolveKey(key({ key: 'ㅋ', code: 'KeyZ', metaKey: true }))).toEqual({ type: 'undo' });
    expect(resolveKey(key({ key: 'ㅋ', code: 'KeyZ', metaKey: true, shiftKey: true }))).toEqual({
      type: 'redo',
    });
    expect(resolveKey(key({ key: 'y', code: 'KeyY', ctrlKey: true }))).toEqual({ type: 'redo' });
    expect(resolveKey(key({ key: 'ㅇ', code: 'KeyD', metaKey: true }))).toEqual({
      type: 'duplicate',
    });
  });

  it('maps zoom, panel, delete, arrows, Enter and Escape', () => {
    expect(resolveKey(key({ key: '=', code: 'Equal', metaKey: true }))).toEqual({ type: 'zoomIn' });
    expect(resolveKey(key({ key: '-', code: 'Minus', ctrlKey: true }))).toEqual({
      type: 'zoomOut',
    });
    expect(resolveKey(key({ key: '0', code: 'Digit0', metaKey: true }))).toEqual({
      type: 'zoomReset',
    });
    expect(resolveKey(key({ key: '1', code: 'Digit1', metaKey: true }))).toEqual({
      type: 'zoomFit',
    });
    expect(resolveKey(key({ key: '₩', code: 'Backslash', metaKey: true }))).toEqual({
      type: 'togglePanel',
    });
    expect(resolveKey(key({ key: 'Backspace' }))).toEqual({ type: 'delete' });
    expect(resolveKey(key({ key: 'ArrowLeft', shiftKey: true }))).toEqual({
      type: 'nudge',
      key: 'ArrowLeft',
      large: true,
    });
    expect(resolveKey(key({ key: 'Enter' }))).toEqual({ type: 'editText' });
    expect(resolveKey(key({ key: 'Escape' }))).toEqual({ type: 'escape' });
  });

  it('maps ⌘⌥K / Ctrl+Alt+K to extractComponent and ⌘⌥B / Ctrl+Alt+B to detachInstance by code', () => {
    // ⌥K types ˚ on a Mac and ㅏ is the K key on a Korean layout: only `code` decides.
    expect(resolveKey(key({ key: '˚', code: 'KeyK', metaKey: true, altKey: true }))).toEqual({
      type: 'extractComponent',
    });
    expect(resolveKey(key({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }))).toEqual({
      type: 'extractComponent',
    });
    expect(resolveKey(key({ key: 'ㅏ', code: 'KeyK', metaKey: true, altKey: true }))).toEqual({
      type: 'extractComponent',
    });
    expect(resolveKey(key({ key: '∫', code: 'KeyB', metaKey: true, altKey: true }))).toEqual({
      type: 'detachInstance',
    });
    expect(resolveKey(key({ key: 'ㅠ', code: 'KeyB', ctrlKey: true, altKey: true }))).toEqual({
      type: 'detachInstance',
    });
  });

  it('leaves K and B alone without both modifiers, with Shift, or as a key without its code', () => {
    expect(resolveKey(key({ key: 'k', code: 'KeyK', metaKey: true }))).toBeNull();
    expect(resolveKey(key({ key: 'k', code: 'KeyK', altKey: true }))).toBeNull();
    expect(
      resolveKey(key({ key: 'K', code: 'KeyK', metaKey: true, altKey: true, shiftKey: true })),
    ).toBeNull();
    expect(resolveKey(key({ key: 'k', code: '', metaKey: true, altKey: true }))).toBeNull();
    expect(resolveKey(key({ key: 'z', code: 'KeyZ', metaKey: true, altKey: true }))).toBeNull();
  });

  it('returns null for unbound keys and odd modifier combinations', () => {
    expect(resolveKey(key({ key: 'a', code: 'KeyA' }))).toBeNull();
    expect(resolveKey(key({ key: 'z', code: 'KeyZ' }))).toBeNull();
    expect(resolveKey(key({ key: 'Delete', altKey: true }))).toBeNull();
    expect(resolveKey(key({ key: 'y', code: 'KeyY', metaKey: true }))).toBeNull();
    expect(resolveKey(key({}))).toBeNull();
  });
});

describe('installKeymap', () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.replaceChildren();
  });

  const setup = (handlers: KeymapHandlers) => {
    uninstall = installKeymap(window, () => handlers);
  };
  const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };

  it('registers exactly one window keydown listener and removes it again', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    setup({ delete: vi.fn() });
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
    uninstall?.();
    uninstall = null;
    expect(remove.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
  });

  it('deletes on Delete from the page and inside a data-keymap-scope="selection" element', () => {
    const remove = vi.fn();
    setup({ delete: remove });
    const event = press({ key: 'Delete' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);

    const tree = document.createElement('div');
    tree.dataset['keymapScope'] = 'selection';
    const row = document.createElement('button');
    tree.append(row);
    document.body.append(tree);
    row.focus();
    press({ key: 'Delete' }, row);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('ignores Delete typed into an input, a textarea or contenteditable', () => {
    const remove = vi.fn();
    setup({ delete: remove });
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.append(input, area, editable);
    for (const target of [input, area, editable]) {
      target.focus();
      press({ key: 'Delete' }, target);
      press({ key: 'z', code: 'KeyZ', metaKey: true }, target);
    }
    expect(remove).not.toHaveBeenCalled();
  });

  it('runs ⌘⌥K and ⌘⌥B from the page and a selection scope, never from a field', () => {
    const extract = vi.fn();
    const detach = vi.fn();
    setup({ extractComponent: extract, detachInstance: detach });
    const event = press({ key: '˚', code: 'KeyK', metaKey: true, altKey: true });
    expect(extract).toHaveBeenCalledWith({ type: 'extractComponent' });
    expect(event.defaultPrevented).toBe(true);
    press({ key: 'ㅠ', code: 'KeyB', ctrlKey: true, altKey: true });
    expect(detach).toHaveBeenCalledTimes(1);

    const input = document.createElement('input');
    const outside = document.createElement('button');
    document.body.append(input, outside);
    input.focus();
    const typed = press({ key: '˚', code: 'KeyK', metaKey: true, altKey: true }, input);
    expect(typed.defaultPrevented).toBe(false);
    // A button outside any selection scope (a panel control) is not where selection keys go.
    outside.focus();
    press({ key: '˚', code: 'KeyK', metaKey: true, altKey: true }, outside);
    press({ key: '∫', code: 'KeyB', metaKey: true, altKey: true }, outside);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('ignores Delete typed into an input inside a selection scope', () => {
    const remove = vi.fn();
    setup({ delete: remove });
    const tree = document.createElement('div');
    tree.dataset['keymapScope'] = 'selection';
    const rename = document.createElement('input');
    tree.append(rename);
    document.body.append(tree);
    rename.focus();
    const event = press({ key: 'Delete' }, rename);
    expect(remove).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('ignores ⌘⌥K and ⌘⌥B typed into an input inside a selection scope', () => {
    const extract = vi.fn();
    const detach = vi.fn();
    setup({ extractComponent: extract, detachInstance: detach });
    const tree = document.createElement('div');
    tree.dataset['keymapScope'] = 'selection';
    const rename = document.createElement('input');
    tree.append(rename);
    document.body.append(tree);
    rename.focus();
    const k = press({ key: '˚', code: 'KeyK', metaKey: true, altKey: true }, rename);
    const b = press({ key: '∫', code: 'KeyB', metaKey: true, altKey: true }, rename);
    expect(extract).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
    expect([k.defaultPrevented, b.defaultPrevented]).toEqual([false, false]);
  });

  it('leaves every key alone while the 컴포넌트로 만들기 dialog is open', () => {
    const handlers = {
      delete: vi.fn(),
      undo: vi.fn(),
      togglePanel: vi.fn(),
      extractComponent: vi.fn(),
    };
    setup(handlers);
    extractDialogStore.getState().open(['a']);
    try {
      const events = [
        press({ key: 'Delete' }),
        press({ key: 'z', code: 'KeyZ', metaKey: true }),
        press({ key: '\\', code: 'Backslash', metaKey: true }),
        press({ key: '˚', code: 'KeyK', metaKey: true, altKey: true }),
      ];
      expect(events.map((event) => event.defaultPrevented)).toEqual([false, false, false, false]);
      for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
    } finally {
      extractDialogStore.getState().close();
    }
    press({ key: 'Delete' });
    expect(handlers.delete).toHaveBeenCalledTimes(1);
  });

  it('ignores keys during IME composition (한글 입력) and already handled keys', () => {
    const remove = vi.fn();
    const nudge = vi.fn();
    setup({ delete: remove, nudge });
    press({ key: 'Backspace', isComposing: true });
    press({ key: 'Process', keyCode: 229 });
    const handled = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(remove).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();
  });

  it('runs selection keys only while focus is on the page or a selection scope', () => {
    const remove = vi.fn();
    const undo = vi.fn();
    setup({ delete: remove, undo });
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    press({ key: 'Delete' }, button);
    press({ key: 'z', code: 'KeyZ', ctrlKey: true }, button);
    expect(remove).not.toHaveBeenCalled();
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('lets ⌘\\ through from a field, and ignores a held-down toggle but repeats arrows', () => {
    const togglePanel = vi.fn();
    const nudge = vi.fn();
    setup({ togglePanel, nudge });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    press({ key: '\\', code: 'Backslash', metaKey: true }, input);
    press({ key: '\\', code: 'Backslash', metaKey: true, repeat: true }, input);
    expect(togglePanel).toHaveBeenCalledTimes(1);
    input.blur();
    press({ key: 'ArrowDown', repeat: true });
    press({ key: 'ArrowDown', repeat: true });
    expect(nudge).toHaveBeenCalledTimes(2);
  });

  it('leaves a key alone (no preventDefault) when no handler is given', () => {
    setup({});
    expect(press({ key: 'Delete' }).defaultPrevented).toBe(false);
  });
});
