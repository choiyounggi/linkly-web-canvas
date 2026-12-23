import { createContext, useContext } from 'react';
import type { PersistenceState } from '../persistence';

/**
 * False while the project has not loaded (or failed to load), and while a past
 * version is shown read-only: the layer panel, the property panel and the
 * canvas keymap must not create ops then. EditorShell provides it.
 */
export const EditingAllowedContext = createContext(true);

/** Why an edit control is off while a past version is shown. */
export const VIEWING_BLOCKED = '버전을 보는 중에는 쓸 수 없습니다';

export function useEditingAllowed(): boolean {
  return useContext(EditingAllowedContext);
}

/** No persistence (tests, local use) or a loaded project. */
export const isEditingAllowed = (save: PersistenceState | null): boolean =>
  save === null || save.phase === 'ready';
