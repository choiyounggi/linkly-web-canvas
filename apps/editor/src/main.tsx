import './styles/tokens.css';
import './styles/global.css';
import { mount } from './mount';
import { createPersistence, warnBeforeUnload } from './persistence';
import { createEditorStore, type EditorStore } from './store';

// Made here, outside React, so StrictMode's double effects cannot create two projects.
const store = createEditorStore();
const persistence = createPersistence({
  store,
  fetch: (url, init) => window.fetch(url, init),
  baseUrl: '/api',
});
warnBeforeUnload(window, persistence);
if (import.meta.env.DEV) {
  // For e2e tests only: there is no UI that makes ops yet. Dropped from production builds.
  (window as Window & { __linklyStore?: EditorStore }).__linklyStore = store;
}
void persistence.start();
mount(document.getElementById('root'), { store, persistence });
