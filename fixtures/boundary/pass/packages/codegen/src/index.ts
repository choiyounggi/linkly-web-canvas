import { IR } from '../../ir/src/index';
import { REGISTRY } from '../../registry/src/index';
import { STYLE } from '../../style/src/index';

export const CODEGEN = [IR, STYLE, REGISTRY].join(',');
