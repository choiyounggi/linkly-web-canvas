// The project pack: the components `discover` found in the user's repo, as a
// pack whose sources are copied into the exported project. T4.4 builds it the
// same way (id, version and source keys are the shared contract), so this is
// a pure function of the discover result and the files' contents.
import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { collectSources, discover, type DiscoverResult } from '../../packages/importer/src/index';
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

export interface UploadedSourceOptions {
  /** Absolute folder of the source repo (`fixtures/repos/vendor-acme`). */
  repoDir: string;
  /** Absolute scratch folder that stands in for the project root; removed at the end. */
  scratch: string;
  /** The source's name: its folder is `src/vendor/<name>` and its palette category. */
  name: string;
  /** Exact versions of the packages the sources import. */
  dependencies: Readonly<Record<string, string>>;
}

/**
 * The project pack T4.4a's server builds from `repoDir` uploaded as source
 * `name`: `repoDir` is copied to `<scratch>/src/vendor/<name>`, discovered
 * with its own tsconfig, and every discovered component's files are gathered
 * with collectSources (`@/` imports rewritten). `dependencies` stands in for
 * the server's resolved versions; throws (SourceCollectError) when the sources
 * import a package it does not name, and when nothing is discovered.
 */
export async function projectPackFromSource(
  options: UploadedSourceOptions,
): Promise<ComponentPack<null>> {
  const { repoDir, scratch, name, dependencies } = options;
  const sourceDir = `src/vendor/${name}`;
  const tsconfig = `${sourceDir}/tsconfig.json`;
  await cp(repoDir, join(scratch, ...sourceDir.split('/')), { recursive: true });
  try {
    const result = await discover({
      root: scratch,
      include: [`${sourceDir}/**/*.tsx`],
      category: name,
      tsconfig,
    });
    if (result.components.length === 0) {
      throw new Error(`no component discovered in ${repoDir}: ${JSON.stringify(result.problems)}`);
    }
    const collected = await collectSources({
      root: scratch,
      sourceDir,
      entries: [...new Set(result.components.map((c) => c.file))],
      // A package not named here is an UNKNOWN_DEPENDENCY, as on the server.
      dependencies,
      tsconfig,
    });
    return {
      id: PROJECT_PACK_ID,
      version: PROJECT_PACK_VERSION,
      dependencies: { ...dependencies },
      components: result.components.map(({ manifest }) => ({ component: null, manifest })),
      source: { files: collected.files, always: Object.keys(collected.files) },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
