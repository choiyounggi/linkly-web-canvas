import { createRegistry } from '@linkly/registry';
import { UI_KIT_CSS, uiKitPack } from '@linkly/ui-kit';
import { startRuntime } from './runtime';

// The editor passes its own origin, the only one this page will talk to, and a
// one-time nonce this page sends back in every message.
const params = new URLSearchParams(window.location.search);
const editorOrigin = params.get('editorOrigin');
const nonce = params.get('nonce');
const container = document.getElementById('canvas');

if (!editorOrigin || !nonce || container === null) {
  console.error(
    '[canvas-runtime] not started: open it from the editor (?editorOrigin= or ?nonce= is missing).',
  );
} else {
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  startRuntime({
    win: window,
    parent: window.parent,
    editorOrigin,
    nonce,
    container,
    registry,
    extraCss: UI_KIT_CSS,
  });
}
