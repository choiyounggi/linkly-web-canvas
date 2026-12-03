import { createRegistry } from '@linkly/registry';
import { UI_KIT_CSS, uiKitPack } from '@linkly/ui-kit';
import { startRuntime } from './runtime';

// The editor passes its own origin, the only one this page will talk to.
const editorOrigin = new URLSearchParams(window.location.search).get('editorOrigin');
const container = document.getElementById('canvas');

if (editorOrigin === null || editorOrigin === '' || container === null) {
  console.error(
    '[canvas-runtime] not started: open it from the editor (?editorOrigin= is missing).',
  );
} else {
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  startRuntime({
    win: window,
    parent: window.parent,
    editorOrigin,
    container,
    registry,
    extraCss: UI_KIT_CSS,
  });
}
