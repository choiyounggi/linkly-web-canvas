import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App';

export function mount(container: HTMLElement | null): Root {
  if (container === null) {
    throw new Error('Editor mount point #root was not found in the document.');
  }
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return root;
}
