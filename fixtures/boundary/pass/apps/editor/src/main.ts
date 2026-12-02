import { CODEGEN } from '../../../packages/codegen/src/index';
import { RENDERER } from '../../../packages/renderer/src/index';

export const EDITOR = [RENDERER, CODEGEN].join(',');
