import { IR } from '../../ir/src/index';
import { REGISTRY } from '../../registry/src/index';

export const IMPORTER = [IR, REGISTRY].join(',');
