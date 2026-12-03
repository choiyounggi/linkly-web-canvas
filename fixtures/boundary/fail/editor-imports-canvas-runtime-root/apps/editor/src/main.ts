// Fails editor-canvas-runtime-protocol-only: the editor imports the runtime
// itself (React, renderer, packs) instead of @linkly/canvas-runtime/protocol.
import { startRuntime } from '../../../packages/canvas-runtime/src/index';

export const EDITOR = startRuntime;
