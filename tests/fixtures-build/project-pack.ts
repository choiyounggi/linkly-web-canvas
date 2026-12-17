// The project pack: the components `discover` found in the user's repo, as a
// pack whose sources are copied into the exported project. T4.4 builds it the
// same way (id, version and source keys are the shared contract), so this is
// a pure function of the discover result and the files' contents.
import type { DiscoverResult } from '../../packages/importer/src/index';
import type { ComponentPack } from '../../packages/registry/src/index';

export const PROJECT_PACK_ID = 'project';
export const PROJECT_PACK_VERSION = '1.0.0';

/**
 * The project pack of `result`: every discovered manifest, no npm
 * dependencies, and as `source.files` the content of each discovered file
 * under its repo-root-relative path (`src/components/DataGrid.tsx`), which is
 * where an `@/components/DataGrid` importPath is looked up. `contents` holds
 * the files by that path; throws when one of them is missing. Files the
 * components import from elsewhere in the repo are not included.
 */
export function projectPackFromDiscover(
  result: DiscoverResult,
  contents: Readonly<Record<string, string>>,
): ComponentPack<null> {
  const files: Record<string, string> = {};
  for (const { file } of result.components) {
    const content = Object.hasOwn(contents, file) ? contents[file] : undefined;
    if (content === undefined) {
      throw new Error(`no content for the discovered file ${file}`);
    }
    files[file] = content;
  }
  return {
    id: PROJECT_PACK_ID,
    version: PROJECT_PACK_VERSION,
    dependencies: {},
    components: result.components.map(({ manifest }) => ({ component: null, manifest })),
    source: { files },
  };
}
