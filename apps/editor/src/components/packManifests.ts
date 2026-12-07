// The pack manifests the code generator uses, for checks the main thread makes
// before a component is created. The runtime palette (PaletteEntry) has no
// exportName or style target, so they are read from @linkly/ui-kit/data, the
// only pack the code generator registers (codeview/handleRequest.ts).
import { uiKitPackData } from '@linkly/ui-kit/data';

type Manifest = (typeof uiKitPackData.components)[number]['manifest'];

const UI_KIT = new Map<string, Manifest>(
  uiKitPackData.components.map(({ manifest }) => [manifest.name, manifest]),
);

/** The names generated code imports the pack components under. */
export const packComponentNames: readonly string[] = [...UI_KIT.values()].map(
  (manifest) => manifest.exportName ?? manifest.name,
);

/** The manifest of pack component `pack`/`name`, or undefined for a pack the generator does not know. */
export function packManifest(pack: string, name: string): Manifest | undefined {
  return pack === uiKitPackData.id ? UI_KIT.get(name) : undefined;
}
