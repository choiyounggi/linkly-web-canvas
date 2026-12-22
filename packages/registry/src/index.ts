export const PACKAGE_NAME = '@linkly/registry';

export type * from './types';
export { REGISTRY_ERROR_CODES, RegistryError, type RegistryErrorCode } from './errors';
export {
  componentManifestSchema,
  componentNameSchema,
  componentPackSchema,
  isSourcePath as isPackSourcePath,
  propNameSchema,
  propSpecSchema,
  themeSpecSchema,
} from './schema';
export { buildTheme } from './theme';
export { packCssVars } from './cssVars';
export { hasTailwindMajor, tailwindMajorWarning } from './tailwind';
export {
  exportKey,
  PACK_EXPORTS,
  PACK_FILES,
  packAdapterProblem,
  packAdapterSchema,
  packFilePath,
  SHARED_GLOBAL,
  SHARED_MODULES,
  type PackAdapter,
  type PackFile,
} from './bundle';
// Shared with the IR's `doc.packs`, so a pinned version and a pack's version follow one rule.
export { isExactVersion } from '@linkly/ir';
export { defineComponent } from './define';
export {
  CHILDREN_SLOT,
  diffPackManifests,
  isEmptyPackDiff,
  upgradeImpact,
  type PackManifestDiff,
  type UpgradeImpactNode,
  type UpgradeOwner,
  type UpgradeProblem,
} from './upgrade';
export {
  createRegistry,
  PRIORITY_CATEGORIES,
  type Listener,
  type ListOptions,
  type Registry,
  type RegistryOptions,
} from './registry';
