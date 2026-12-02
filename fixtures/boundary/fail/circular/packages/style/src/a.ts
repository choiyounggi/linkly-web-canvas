// Violation: a.ts -> b.ts -> a.ts is a cycle.
import { B } from './b';

export const A = 'a';
export const AB = `${A}${B}`;
