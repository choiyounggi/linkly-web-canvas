import { afterEach, describe, expect, it, vi } from 'vitest';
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
