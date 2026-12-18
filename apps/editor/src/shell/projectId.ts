import { createContext, useContext } from 'react';

/**
 * The id of the open project on the server; null without persistence (tests,
 * local use) or before the project has loaded. EditorShell provides it.
 */
export const ProjectIdContext = createContext<string | null>(null);

export function useProjectId(): string | null {
  return useContext(ProjectIdContext);
}
