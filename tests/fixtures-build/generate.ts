// Writes one fixture's generated project to fixtures/out/<name>/ the way the
// editor's export would: generateProject with the ui-kit pack's data (plus
// the MUI, project and shadcn/ui packs for `mixed`, shadcn/ui for `shadcn`, an
// uploaded-source project pack for `vendor`), then planProjectWrite over an empty
// disk, then every planned write.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { generateProject, planProjectWrite } from '../../packages/codegen/src/index';
import { discover } from '../../packages/importer/src/index';
import { parseDocument, type CanvasDocument } from '../../packages/ir/src/index';
import { muiPackData } from '../../packages/pack-mui/src/index';
import { shadcnPackData } from '../../packages/pack-shadcn/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { uiKitPackData } from '../../packages/ui-kit/src/data';
import { fileInside, outputDir } from './lib';
import { projectPackFromDiscover, projectPackFromSource } from './project-pack';

export interface PageInfo {
  /** The page's name in the document (`Login`). */
  name: string;
  route: string;
  /** The node the canvas draws for it. */
  root: string;
}

/**
 * The ui-kit pack with the data of packages/ui-kit/src/pack.ts (id, version,
 * dependencies, sources, manifests) and stand-ins for the React components,
 * which codegen never calls: importing pack.ts would pull the components into
 * the root type check, which has no DOM lib (tests/codegen does the same).
 */
const uiKitPack = {
  ...uiKitPackData,
  components: Object.values(manifests).map((m) => defineComponent({ displayName: m.name }, m)),
};

/** The repo whose discovered components are the `mixed` fixture's project pack. */
export const MIXED_REPO = 'fixtures/repos/m4-mixed';

/** The source repo the `vendor` fixture's project pack is uploaded from, as source `acme`. */
export const VENDOR_REPO = 'fixtures/repos/vendor-acme';
/** The exact versions the server would resolve vendor-acme's `clsx: ^2.1.0` to. */
export const VENDOR_DEPENDENCIES = { clsx: '2.1.1' } as const;

/** Pack data with stand-ins for its components (codegen reads manifests only). */
const standIns = (data: ComponentPack<null>): ComponentPack => ({
  ...data,
  components: data.components.map(({ manifest }) =>
    defineComponent({ displayName: manifest.name }, manifest),
  ),
});

/** The project pack of `<repo>/<MIXED_REPO>`: discover, then each discovered file's content. */
export async function mixedProjectPack(repo: string): Promise<ComponentPack<null>> {
  const root = `${repo}/${MIXED_REPO}`;
  const result = await discover({ root });
  const contents: Record<string, string> = {};
  for (const { file } of result.components) {
    contents[file] = await readFile(`${root}/${file}`, 'utf8');
  }
  return projectPackFromDiscover(result, contents);
}

/** The project pack of `<repo>/<VENDOR_REPO>` uploaded as `acme`, gathered in a scratch folder under .claude/tmp. */
export function vendorProjectPack(repo: string): Promise<ComponentPack<null>> {
  return projectPackFromSource({
    repoDir: `${repo}/${VENDOR_REPO}`,
    scratch: `${repo}/.claude/tmp/fixtures-vendor/${process.pid}-${randomUUID().slice(0, 8)}`,
    name: 'acme',
    dependencies: VENDOR_DEPENDENCIES,
  });
}

/**
 * The registry fixture `name` is generated with: ui-kit, for `mixed` also MUI,
 * the discovered project pack and shadcn/ui, for `shadcn` also shadcn/ui, for
 * `vendor` also the uploaded-source project pack.
 */
export async function fixtureRegistry(repo: string, name: string): Promise<Registry> {
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  if (name === 'mixed') {
    registry.registerPack(standIns(muiPackData));
    registry.registerPack(standIns(await mixedProjectPack(repo)));
  }
  if (name === 'mixed' || name === 'shadcn') registry.registerPack(standIns(shadcnPackData));
  if (name === 'vendor') registry.registerPack(standIns(await vendorProjectPack(repo)));
  return registry;
}

export async function loadFixture(repo: string, name: string): Promise<CanvasDocument> {
  const path = `${repo}/fixtures/documents/${name}.json`;
  const parsed = parseDocument(JSON.parse(await readFile(path, 'utf8')) as unknown);
  if (!parsed.ok) throw new Error(`${path} does not parse: ${JSON.stringify(parsed.issues)}`);
  return parsed.doc;
}

/** The document's pages in page-id order, as generateProject orders them. */
export const pagesOf = (doc: CanvasDocument): PageInfo[] =>
  Object.entries(doc.pages)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, page]) => ({ name: page.name, route: page.route, root: page.root }));

/**
 * Deletes `fixtures/out/<name>` (only that folder: outputDir checks the path)
 * and writes the generated project there. Returns the folder.
 */
export async function writeFixtureProject(
  repo: string,
  name: string,
  doc: CanvasDocument,
): Promise<string> {
  const dir = outputDir(repo, name);
  const project = await generateProject(doc, { registry: await fixtureRegistry(repo, name) });
  const plan = await planProjectWrite(project, () => undefined);
  if (plan.conflicts.length > 0 || plan.writes.length !== project.files.length) {
    throw new Error(`planProjectWrite over an empty disk did not plan every file`);
  }
  await rm(dir, { recursive: true, force: true });
  for (const file of plan.writes) {
    const target = fileInside(dir, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
  return dir;
}
