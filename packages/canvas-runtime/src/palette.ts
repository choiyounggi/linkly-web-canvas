import type { Registry } from '@linkly/registry';
import type { PaletteEntry } from './protocol';

/**
 * The serializable part of every registered manifest, in registry order: no
 * component, no theme bridge, no import path. Sent to the editor in `ready`.
 */
export function buildPalette(registry: Registry): PaletteEntry[] {
  return registry.list().map(({ pack, manifest }) => {
    const entry: PaletteEntry = {
      pack,
      name: manifest.name,
      category: manifest.category,
      defaultSize: { width: manifest.defaultSize.width, height: manifest.defaultSize.height },
      canHaveChildren: manifest.canHaveChildren,
      // Registry manifests are deeply frozen plain data; a JSON copy drops the freeze.
      props: JSON.parse(JSON.stringify(manifest.props)) as PaletteEntry['props'],
    };
    if (manifest.label !== undefined) entry.label = manifest.label;
    if (manifest.description !== undefined) entry.description = manifest.description;
    return entry;
  });
}
