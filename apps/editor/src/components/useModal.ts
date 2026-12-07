// What makes a dialog modal in this editor, shared by 컴포넌트로 만들기 and the
// 노출 해제 confirmation: keys stay in the dialog (the editor's keymap listens
// on window), Escape cancels, Tab cycles inside, and focus never leaves it.
import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { openModal } from './modalStore';

/** Clicks that do their own thing with focus; any other click in the dialog keeps focus where it is. */
const FOCUS_TAKING = 'input, textarea, button, label, select';

const FOCUSABLE = 'input:not(:disabled), button:not(:disabled), [tabindex="0"]';

/**
 * Handlers for a modal dialog: spread `backdropProps` on the backdrop and
 * `dialogProps(onEscape)` on the element with role="dialog". Call
 * `markClosing()` before moving focus out on purpose (closing), so it is not
 * pulled back.
 */
export function useModal() {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  // Counted open while mounted, so the window keymap ignores keys even with focus on the page.
  useEffect(() => openModal(), []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, onEscape: () => void) => {
    // The editor's keymap listens on window: keys pressed in the dialog stay in the dialog.
    event.stopPropagation();
    // Escape during 한글 composition ends the composition, not the dialog.
    // keyCode 229: Safari reports composition this way without isComposing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
    } else if (event.key === 'Tab') {
      // aria-modal: Tab cycles inside the dialog.
      const items = [...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = items[0];
      const last = items.at(-1);
      if (first === undefined || last === undefined) return;
      if (document.activeElement === dialogRef.current) {
        // Focus on the box itself (after a click on the title): into the controls, not out.
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  // A click on the title, the padding or the backdrop would move focus to the
  // page, where the editor's keys act on the canvas behind the dialog.
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || event.target.closest(FOCUS_TAKING) === null) {
      event.preventDefault();
    }
  };

  // Focus leaving the dialog any other way (a focused button disabled, a blur) comes back to it.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (closingRef.current) return;
    const next = event.relatedTarget;
    if (next instanceof Node && dialogRef.current?.contains(next)) return;
    dialogRef.current?.focus();
  };

  return {
    markClosing: () => {
      closingRef.current = true;
    },
    backdropProps: { onMouseDown },
    dialogProps: (onEscape: () => void) =>
      ({
        ref: dialogRef,
        role: 'dialog',
        'aria-modal': true,
        tabIndex: -1,
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => onKeyDown(event, onEscape),
        onBlur,
      }) as const,
  };
}
