import { CANVAS_RUNTIME } from '../../../packages/canvas-runtime/src/index';
import { IMPORTER } from '../../../packages/importer/src/index';
import { PACK_BUILDER } from '../../../packages/pack-builder/src/index';
import { UI_KIT } from '../../../packages/ui-kit/src/index';

export const SERVER = [CANVAS_RUNTIME, IMPORTER, PACK_BUILDER, UI_KIT].join(',');
