// Fails ui-kit-registry-type-only: a value import of registry outside a test file.
import { createRegistry } from '../../registry/src/index';

export const REGISTRY = createRegistry();
