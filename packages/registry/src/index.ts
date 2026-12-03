export const PACKAGE_NAME = '@linkly/registry';

export type * from './types';
export { REGISTRY_ERROR_CODES, RegistryError, type RegistryErrorCode } from './errors';
export {
  componentManifestSchema,
  componentNameSchema,
  componentPackSchema,
  propNameSchema,
  propSpecSchema,
} from './schema';
export { defineComponent } from './define';
export {
  createRegistry,
  PRIORITY_CATEGORIES,
  type Listener,
  type ListOptions,
  type Registry,
  type RegistryOptions,
} from './registry';
