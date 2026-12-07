// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEXT_EDIT_MAX_LENGTH } from './protocol';
import { createTextEditor, type TextEditEndEvent, type TextEditor } from './textEdit';

let editor: TextEditor | null = null;

/** A container with one drawn node `t1`, and an editor over it. */
function setup() {
  const container = document.createElement('div');
  const node = document.createElement('p');
  node.setAttribute('data-lc-id', 't1');
  node.textContent = 'Hello';
  container.append(node);
  document.body.append(container);
  const onEnd = vi.fn<(end: TextEditEndEvent) => void>();
  editor = createTextEditor({ win: window, container, onEnd });
  const copy = () => document.querySelector<HTMLElement>('[data-lc-text-edit]');
  return { editor, node, onEnd, copy };
}

const key = (target: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

afterEach(() => {
  editor?.dispose();
  editor = null;
  document.body.replaceChildren();
  document.head.replaceChildren();
});

describe('createTextEditor', () => {
  it('commits on Enter with the typed text and removes the copy', () => {
    const { editor, onEnd, copy } = setup();
    editor.start('t1', { text: 'Hello', multiline: false });
    expect(editor.editing()).toBe('t1');
    expect(document.activeElement).toBe(copy());
    copy()!.textContent = 'Bye';
    const event = key(copy()!, { key: 'Enter' });
    expect(event.defaultPrevented).toBe(true);
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ id: 't1', text: 'Bye', committed: true });
    expect(copy()).toBeNull();
    expect(editor.editing()).toBeNull();
  });

  it('ends without committing on Escape, and commits on blur', () => {
    const { editor, onEnd, copy } = setup();
    editor.start('t1', { text: 'Hello', multiline: false });
    copy()!.textContent = 'thrown away';
    key(copy()!, { key: 'Escape' });
    expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: 'thrown away', committed: false });

    editor.start('t1', { text: 'Hello', multiline: false });
    copy()!.textContent = 'kept';
    copy()!.blur();
    expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: 'kept', committed: true });
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it('keeps editing on Shift+Enter only when multiline, and keeps the line break', () => {
    const { editor, onEnd, copy } = setup();
    editor.start('t1', { text: 'Hello', multiline: true });
    const shiftEnter = key(copy()!, { key: 'Enter', shiftKey: true });
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(editor.editing()).toBe('t1');
    copy()!.textContent = 'one\ntwo';
    key(copy()!, { key: 'Enter' });
    expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: 'one\ntwo', committed: true });

    // One line: Shift+Enter ends the edit like Enter, and line breaks become spaces.
    editor.start('t1', { text: 'Hello', multiline: false });
    copy()!.textContent = 'one\r\ntwo';
    expect(key(copy()!, { key: 'Enter', shiftKey: true }).defaultPrevented).toBe(true);
    expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: 'one two', committed: true });
  });

  it('ignores Enter and Escape while an IME composition (한글) is running', () => {
    const { editor, onEnd, copy } = setup();
    editor.start('t1', { text: '', multiline: false });
    key(copy()!, { key: 'Enter', isComposing: true });
    key(copy()!, { key: 'Enter', keyCode: 229 });
    key(copy()!, { key: 'Escape', isComposing: true });
    expect(onEnd).not.toHaveBeenCalled();
    expect(editor.editing()).toBe('t1');
  });

  it(`sends at most ${TEXT_EDIT_MAX_LENGTH} characters`, () => {
    const { editor, onEnd, copy } = setup();
    editor.start('t1', { text: '', multiline: false });
    copy()!.textContent = 'a'.repeat(TEXT_EDIT_MAX_LENGTH + 1);
    key(copy()!, { key: 'Enter' });
    expect(onEnd.mock.calls[0]?.[0].text).toBe('a'.repeat(TEXT_EDIT_MAX_LENGTH));
  });

  it('shows markup in the text as characters, never as elements', () => {
    const { editor, onEnd, copy } = setup();
    const markup = '<img src=x onerror=alert(1)>';
    editor.start('t1', { text: markup, multiline: false });
    expect(copy()!.querySelector('img')).toBeNull();
    expect(copy()!.children).toHaveLength(0);
    expect(copy()!.textContent).toBe(markup);
    key(copy()!, { key: 'Enter' });
    expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: markup, committed: true });
  });

  it('asks for plain-text editing and sends only the characters of pasted rich content', () => {
    // jsdom has no contentEditable property: lend one, as a browser has, to see what is asked for.
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'contentEditable');
    Object.defineProperty(HTMLElement.prototype, 'contentEditable', {
      configurable: true,
      get(this: HTMLElement) {
        return this.getAttribute('contenteditable') ?? 'inherit';
      },
      set(this: HTMLElement, value: string) {
        this.setAttribute('contenteditable', value);
      },
    });
    try {
      const { editor, onEnd, copy } = setup();
      editor.start('t1', { text: '', multiline: false });
      expect(copy()!.getAttribute('contenteditable')).toBe('plaintext-only');
      // Whatever markup a paste leaves in the copy, only its characters go back.
      copy()!.innerHTML = '<b>굵게</b> <a href="https://example.test">링크</a>';
      key(copy()!, { key: 'Enter' });
      expect(onEnd).toHaveBeenLastCalledWith({ id: 't1', text: '굵게 링크', committed: true });
    } finally {
      if (descriptor === undefined)
        Reflect.deleteProperty(HTMLElement.prototype, 'contentEditable');
      else Object.defineProperty(HTMLElement.prototype, 'contentEditable', descriptor);
    }
  });

  it('ends without committing when the node leaves the document, and not before', () => {
    const { editor, onEnd } = setup();
    editor.start('t1', { text: 'Hello', multiline: false });
    editor.syncDocument({ t1: {}, other: {} });
    expect(onEnd).not.toHaveBeenCalled();
    editor.syncDocument({ other: {} });
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ id: 't1', text: 'Hello', committed: false });
    expect(editor.editing()).toBeNull();
  });

  it('ends at once without committing when the node is not drawn', () => {
    const { editor, onEnd, copy } = setup();
    editor.start('missing', { text: 'x', multiline: false });
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ id: 'missing', text: 'x', committed: false });
    expect(copy()).toBeNull();
    expect(editor.editing()).toBeNull();
  });

  it('hides the node while editing and gives its visibility back afterwards', () => {
    const { editor, node, copy } = setup();
    node.style.visibility = 'visible';
    const before = getComputedStyle(node).visibility;
    editor.start('t1', { text: 'Hello', multiline: false });
    expect(getComputedStyle(node).visibility).toBe('hidden');
    expect(node.getAttribute('style')).toBe('visibility: visible;');
    key(copy()!, { key: 'Escape' });
    expect(getComputedStyle(node).visibility).toBe(before);
    expect(document.head.querySelector('style')).toBeNull();
  });
});
