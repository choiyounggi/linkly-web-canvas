import { CHANNEL } from '../../../packages/canvas-runtime/src/protocol';
import { CODEGEN } from '../../../packages/codegen/src/index';
import { RENDERER } from '../../../packages/renderer/src/index';

export const EDITOR = [RENDERER, CODEGEN, CHANNEL].join(',');
