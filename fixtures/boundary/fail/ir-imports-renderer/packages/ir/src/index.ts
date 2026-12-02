// Violation: ir may not depend on any workspace package.
import { RENDERER } from '../../renderer/src/index';

export const IR = `ir+${RENDERER}`;
