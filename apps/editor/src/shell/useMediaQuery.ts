import { useCallback, useSyncExternalStore } from 'react';

const hasMatchMedia = () => typeof window.matchMedia === 'function';

/** True while the query matches. Without `matchMedia` (old engines, jsdom) it is true. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!hasMatchMedia()) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  const getSnapshot = () => !hasMatchMedia() || window.matchMedia(query).matches;
  return useSyncExternalStore(subscribe, getSnapshot, () => true);
}
