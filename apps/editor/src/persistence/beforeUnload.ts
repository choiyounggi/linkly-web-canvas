import type { Persistence } from './persistence';

type ListenerTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/**
 * Asks the browser to confirm leaving the page while an edit is not saved.
 * Returns the function that removes the listener.
 */
export function warnBeforeUnload(
  target: ListenerTarget,
  persistence: Pick<Persistence, 'hasUnsavedChanges'>,
): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!persistence.hasUnsavedChanges()) return;
    event.preventDefault();
    // Older browsers show the prompt only when returnValue is set.
    event.returnValue = '';
  };
  target.addEventListener('beforeunload', onBeforeUnload);
  return () => target.removeEventListener('beforeunload', onBeforeUnload);
}
