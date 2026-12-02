// Violation: no package may import from apps/*.
import { EDITOR } from '../../../apps/editor/src/main';

export const REGISTRY = `registry+${EDITOR}`;
