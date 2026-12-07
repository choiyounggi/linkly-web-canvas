// The editor's one window keydown listener. Letter keys are matched by
// `event.code` (KeyD, KeyZ) so they work on a Korean layout too.
import type { ArrowKey } from '../canvas/editOps';
import { extractDialogStore } from '../components/componentActions';
import { isTogglePanelShortcut } from './keyboard';

export type KeyCommand =
  | { type: 'togglePanel' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'zoomIn' }
  | { type: 'zoomOut' }
  | { type: 'zoomReset' }
  | { type: 'zoomFit' }
  | { type: 'delete' }
  | { type: 'nudge'; key: ArrowKey; large: boolean }
  | { type: 'duplicate' }
  | { type: 'editText' }
  | { type: 'escape' }
  | { type: 'extractComponent' }
  | { type: 'detachInstance' };

type KeyFields = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>;

/** Commands that act on the selection: only while focus is on the page or a selection scope. */
const SELECTION_COMMANDS = new Set<KeyCommand['type']>([
  'delete',
  'nudge',
  'duplicate',
  'editText',
  'escape',
  'extractComponent',
  'detachInstance',
]);

const ARROWS = new Set<string>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** The command a key press means, or null. Pure: no focus or target checks. */
export function resolveKey(event: KeyFields): KeyCommand | null {
  const mod = event.metaKey || event.ctrlKey;
  if (isTogglePanelShortcut(event)) return { type: 'togglePanel' };
  // ⌘⌥ / Ctrl+Alt: ⌥ changes `key` (⌥K types ˚), so only `code` is reliable here.
  if (mod && event.altKey) {
    if (event.shiftKey) return null;
    if (event.code === 'KeyK') return { type: 'extractComponent' };
    if (event.code === 'KeyB') return { type: 'detachInstance' };
    return null;
  }
  if (mod && !event.altKey) {
    switch (event.code) {
      case 'KeyZ':
        return event.shiftKey ? { type: 'redo' } : { type: 'undo' };
      case 'KeyY':
        return event.ctrlKey && !event.metaKey && !event.shiftKey ? { type: 'redo' } : null;
      case 'Equal':
      case 'NumpadAdd':
        return { type: 'zoomIn' };
      case 'Minus':
      case 'NumpadSubtract':
        return event.shiftKey ? null : { type: 'zoomOut' };
      case 'Digit0':
      case 'Numpad0':
        return event.shiftKey ? null : { type: 'zoomReset' };
      case 'Digit1':
      case 'Numpad1':
        return event.shiftKey ? null : { type: 'zoomFit' };
      case 'KeyD':
        return event.shiftKey ? null : { type: 'duplicate' };
      default:
        return null;
    }
  }
  if (mod || event.altKey) return null;
  if (event.key === 'Delete' || event.key === 'Backspace') {
    return event.shiftKey ? null : { type: 'delete' };
  }
  if (ARROWS.has(event.key)) {
    return { type: 'nudge', key: event.key as ArrowKey, large: event.shiftKey };
  }
  if (event.key === 'Enter' && !event.shiftKey) return { type: 'editText' };
  if (event.key === 'Escape') return { type: 'escape' };
  return null;
}

/** Where typing goes: a field the key belongs to, not a shortcut. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof (target as Partial<Element>).closest !== 'function') return false;
  const element = target as HTMLElement;
  return (
    element.isContentEditable ||
    element.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
      null
  );
}

/** Focus is on nothing in particular (the page) or inside a selection scope. */
function inSelectionScope(doc: Document): boolean {
  const active = doc.activeElement;
  if (active === null || active === doc.body || active === doc.documentElement) return true;
  return active.closest('[data-keymap-scope="selection"]') !== null;
}

export type KeymapHandlers = {
  [K in KeyCommand['type']]?: (command: Extract<KeyCommand, { type: K }>) => void;
};

/**
 * Installs the editor keymap on `win`: one keydown listener for the whole
 * editor. Skips events already handled (defaultPrevented), IME composition
 * (한글 입력) and keys typed into a field (except ⌘\); selection commands run only while
 * focus is on the page or inside `[data-keymap-scope="selection"]`.
 * `getHandlers` is read on every key, so handlers can change without
 * reinstalling. A command with a handler gets preventDefault.
 */
export function installKeymap(win: Window, getHandlers: () => KeymapHandlers): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    // The 컴포넌트로 만들기 dialog is modal: no key reaches the canvas behind it,
    // wherever focus went. The dialog handles its own keys (Escape).
    if (extractDialogStore.getState().request !== null) return;
    // keyCode 229: Safari reports composition this way without isComposing.
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const command = resolveKey(event);
    if (command === null) return;
    // ⌘\ types nothing, so it works from a field too (the panel moves focus off it).
    if (command.type !== 'togglePanel' && isTypingTarget(event.target)) return;
    if (SELECTION_COMMANDS.has(command.type) && !inSelectionScope(win.document)) return;
    const handler = getHandlers()[command.type] as ((c: KeyCommand) => void) | undefined;
    if (handler === undefined) return;
    event.preventDefault();
    // A held-down key repeats: fine for arrows, wrong for toggles and one-shot commands.
    if (
      event.repeat &&
      command.type !== 'nudge' &&
      command.type !== 'undo' &&
      command.type !== 'redo'
    ) {
      return;
    }
    handler(command);
  };
  win.addEventListener('keydown', onKeyDown);
  return () => win.removeEventListener('keydown', onKeyDown);
}
