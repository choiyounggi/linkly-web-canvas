// Fails ui-kit-registry-type-only: a value re-export pulls registry in at runtime
// just like a value import does.
export { createRegistry } from '../../registry/src/index';
