// Violation: packages/ir may depend on zod only, not on Node built-ins.
import { sep } from 'node:path';

export const IR = `ir${sep}`;
