// Fails canvas-runtime-protocol-only-zod-and-ir: the editor imports this file,
// so it may not pull in the renderer (React) even though the runtime may.
import { RENDERER } from '../../renderer/src/index';

export const CHANNEL = `linkly-canvas+${RENDERER}`;
