import { useSyncExternalStore } from 'react';
import type { Persistence, PersistenceState } from './persistence';

const noSubscribe = () => () => {};
const noState = () => null;

/** The persistence state, re-rendering on change; null when there is no persistence. */
export function usePersistenceState(persistence: Persistence | undefined): PersistenceState | null {
  return useSyncExternalStore(
    persistence?.subscribe ?? noSubscribe,
    persistence?.getState ?? noState,
  );
}
