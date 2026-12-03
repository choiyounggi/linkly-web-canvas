import { RegistryError } from './errors';
import { freezeData } from './freeze';
import { componentManifestSchema, formatIssues } from './schema';
import type { ComponentManifest, RegisteredComponent } from './types';

/**
 * Pairs a component with its manifest after checking the manifest. Throws
 * `RegistryError('INVALID_MANIFEST')` whose message names every failing
 * path, e.g. `props.size.default`. The returned manifest is a frozen copy.
 */
export function defineComponent<C>(
  component: C,
  manifest: ComponentManifest,
): RegisteredComponent<C> {
  const parsed = componentManifestSchema.safeParse(manifest);
  if (!parsed.success) throw new RegistryError('INVALID_MANIFEST', formatIssues(parsed.error));
  return Object.freeze({ component, manifest: freezeData(parsed.data) });
}
