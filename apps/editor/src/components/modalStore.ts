// How many modal dialogs are open. The editor's window keymap ignores every
// key while one is, wherever focus went (a click on the page, a removed
// button): keys must not reach the canvas behind a dialog.
import { createStore } from 'zustand/vanilla';

export const modalStore = createStore<{ open: number }>()(() => ({ open: 0 }));

/** Counts one more open modal; the returned function closes it (again: no effect). */
export function openModal(): () => void {
  modalStore.setState((state) => ({ open: state.open + 1 }));
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    modalStore.setState((state) => ({ open: state.open - 1 }));
  };
}

export const isModalOpen = (): boolean => modalStore.getState().open > 0;
