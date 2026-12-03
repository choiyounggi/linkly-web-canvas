import type { Persistence } from './persistence';
import { EDITOR_MIN_WIDTH_QUERY } from './shell/breakpoints';
import { EditorShell } from './shell/EditorShell';
import { SmallScreenNotice } from './shell/SmallScreenNotice';
import { useMediaQuery } from './shell/useMediaQuery';
import { EditorStoreProvider, type EditorStore } from './store';

export interface AppProps {
  /** Defaults to a new store per mount. */
  store?: EditorStore;
  /** Saves `store` to the server; without it nothing is loaded or saved. */
  persistence?: Persistence;
}

export function App({ store, persistence }: AppProps) {
  const wideEnough = useMediaQuery(EDITOR_MIN_WIDTH_QUERY);
  return (
    <EditorStoreProvider {...(store !== undefined && { store })}>
      {wideEnough ? <EditorShell persistence={persistence} /> : <SmallScreenNotice />}
    </EditorStoreProvider>
  );
}
