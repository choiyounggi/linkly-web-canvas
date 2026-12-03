import { createContext, useContext } from 'react';
import type { PersistenceState } from '../persistence';

/**
 * False while the project has not loaded (or failed to load): the layer panel,
 * the property panel and the canvas keymap must not create ops then, or they
 * would edit an empty placeholder document. EditorShell provides it.
 */
export const EditingAllowedContext = createContext(true);

export function useEditingAllowed(): boolean {
  return useContext(EditingAllowedContext);
}

/** No persistence (tests, local use) or a loaded project. */
export const isEditingAllowed = (save: PersistenceState | null): boolean =>
  save === null || save.phase === 'ready';
