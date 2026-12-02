import { IR } from '../../ir/src/index';
import { REGISTRY } from '../../registry/src/index';
import { STYLE } from '../../style/src/index';

export const RENDERER = [IR, STYLE, REGISTRY].join(',');
