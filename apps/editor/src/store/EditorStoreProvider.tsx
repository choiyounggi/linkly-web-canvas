import { createContext, useContext, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { createEditorStore, type EditorState, type EditorStore } from './editorStore';

const EditorStoreContext = createContext<EditorStore | null>(null);

/**
 * Gives its subtree one editor store: `store` if passed, otherwise a new one
 * per mount, so two editors (or two tests) never share state.
 */
export function EditorStoreProvider({
  store,
  children,
}: {
  store?: EditorStore;
  children: ReactNode;
}) {
  const [ownStore] = useState(() => store ?? createEditorStore());
  return (
    <EditorStoreContext.Provider value={store ?? ownStore}>{children}</EditorStoreContext.Provider>
  );
}

/** The provider's store itself, for actions called outside render. */
export function useEditorStoreApi(): EditorStore {
  const store = useContext(EditorStoreContext);
  if (store === null) {
    throw new Error('useEditorStore must be used inside <EditorStoreProvider>.');
  }
  return store;
}

/** Re-renders when `selector`'s result changes (compared with Object.is). */
export function useEditorStore<T>(selector: (state: EditorState) => T): T {
  return useStore(useEditorStoreApi(), selector);
}
