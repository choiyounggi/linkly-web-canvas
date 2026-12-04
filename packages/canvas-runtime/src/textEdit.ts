// In-place text editing on the canvas. The DOM React renders is never changed:
// the node is hidden with a stylesheet rule and an editable copy with the same
// font, colour, padding and width is laid over it.
import type { NodeId } from '@linkly/ir';
import { TEXT_EDIT_MAX_LENGTH } from './protocol';

export interface TextEditEndEvent {
  id: NodeId;
  text: string;
  committed: boolean;
}

export interface TextEditorOptions {
  win: Window & typeof globalThis;
  /** The element the canvas is rendered into: the node is looked up inside it. */
  container: HTMLElement;
  onEnd: (end: TextEditEndEvent) => void;
}

export interface TextEditor {
  /**
   * Edits node `id` starting from `text`. Shift+Enter makes a new line only when
   * `multiline`. Ends at once (not committed) when the node is not drawn. A
   * running edit is committed first.
   */
  start(id: NodeId, init: { text: string; multiline: boolean }): void;
  /** Ends the running edit without keeping it. */
  cancel(): void;
  /** Ends the running edit (not committed) when its node is no longer in `nodes`. */
  syncDocument(nodes: Readonly<Record<NodeId, unknown>>): void;
  /** The node being edited, or null. */
  editing(): NodeId | null;
  dispose(): void;
}

/** Computed properties the copy takes from the node, so the text sits where it was. */
const COPIED = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'color',
  'background-color',
  'border-radius',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
] as const;

const cssString = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`;

function findNode(container: HTMLElement, id: NodeId): HTMLElement | null {
  for (const element of container.querySelectorAll<HTMLElement>('[data-lc-id]')) {
    if (element.getAttribute('data-lc-id') === id) return element;
  }
  return null;
}

/** The copy's text with line breaks as '\n'; one line when not multiline; capped in length. */
function readText(element: HTMLElement, multiline: boolean): string {
  const raw =
    typeof element.innerText === 'string' ? element.innerText : (element.textContent ?? '');
  let text = raw.replace(/\r\n?/g, '\n');
  if (!multiline) text = text.replace(/\n/g, ' ');
  return text.slice(0, TEXT_EDIT_MAX_LENGTH);
}

export function createTextEditor({ win, container, onEnd }: TextEditorOptions): TextEditor {
  const doc = container.ownerDocument;
  let current: {
    id: NodeId;
    multiline: boolean;
    copy: HTMLElement;
    hide: HTMLStyleElement;
    stop: () => void;
  } | null = null;

  const finish = (committed: boolean): void => {
    const edit = current;
    if (edit === null) return;
    // Cleared first: removing the focused copy fires blur, which comes back here.
    current = null;
    const text = readText(edit.copy, edit.multiline);
    edit.stop();
    edit.copy.remove();
    edit.hide.remove();
    onEnd({ id: edit.id, text, committed });
  };

  const start: TextEditor['start'] = (id, { text, multiline }) => {
    finish(true);
    const target = findNode(container, id);
    if (target === null) {
      onEnd({ id, text, committed: false });
      return;
    }
    const box = target.getBoundingClientRect();
    const computed = win.getComputedStyle(target);

    const hide = doc.createElement('style');
    hide.textContent = `[data-lc-id=${cssString(id)}]{visibility:hidden !important}`;
    doc.head.append(hide);

    const copy = doc.createElement('div');
    copy.setAttribute('data-lc-text-edit', id);
    copy.setAttribute('role', 'textbox');
    copy.setAttribute('aria-multiline', String(multiline));
    try {
      // Plain text only: pasted markup and Shift+Enter give text and '\n'.
      copy.contentEditable = 'plaintext-only';
    } catch {
      copy.contentEditable = 'true';
    }
    // Where the property is not implemented (jsdom), the attribute still makes it editable.
    if (!copy.hasAttribute('contenteditable')) copy.setAttribute('contenteditable', 'true');
    copy.tabIndex = -1;
    for (const name of COPIED) copy.style.setProperty(name, computed.getPropertyValue(name));
    Object.assign(copy.style, {
      position: 'absolute',
      left: `${box.left + win.scrollX}px`,
      top: `${box.top + win.scrollY}px`,
      width: `${box.width}px`,
      minHeight: `${box.height}px`,
      boxSizing: 'border-box',
      margin: '0',
      border: '0',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      outline: '2px solid #2357d9',
      zIndex: '2147483647',
    });
    copy.textContent = text;

    const onKeyDown = (event: KeyboardEvent): void => {
      // Enter that ends an IME composition (한글) is not the user's Enter.
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if (event.key === 'Enter' && !(event.shiftKey && multiline)) {
        event.preventDefault();
        finish(true);
      }
    };
    const onBlur = (): void => finish(true);
    copy.addEventListener('keydown', onKeyDown);
    copy.addEventListener('blur', onBlur);
    doc.body.append(copy);
    current = {
      id,
      multiline,
      copy,
      hide,
      stop: () => {
        copy.removeEventListener('keydown', onKeyDown);
        copy.removeEventListener('blur', onBlur);
      },
    };

    copy.focus();
    const range = doc.createRange();
    range.selectNodeContents(copy);
    const selection = win.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  return {
    start,
    cancel: () => finish(false),
    syncDocument(nodes) {
      if (current !== null && !Object.hasOwn(nodes, current.id)) finish(false);
    },
    editing: () => current?.id ?? null,
    dispose: () => finish(false),
  };
}
