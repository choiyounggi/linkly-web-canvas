// Passes editor-canvas-runtime-protocol-only (the editor imports this file) and
// canvas-runtime-protocol-only-zod-and-ir (it imports ir only).
import { IR } from '../../ir/src/index';

export const CHANNEL = `linkly-canvas+${IR}`;
