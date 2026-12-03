import { RENDERER } from '../../renderer/src/index';
import { UI_KIT } from '../../ui-kit/src/index';
import { CHANNEL } from './protocol';

export const CANVAS_RUNTIME = `runtime+${RENDERER}+${UI_KIT}+${CHANNEL}`;
