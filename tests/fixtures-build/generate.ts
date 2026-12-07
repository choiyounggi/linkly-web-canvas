// Writes one fixture's generated project to fixtures/out/<name>/ the way the
// editor's export would: generateProject with the ui-kit pack's data, then
// planProjectWrite over an empty disk, then every planned write.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { generateProject, planProjectWrite } from '../../packages/codegen/src/index';
import { parseDocument, type CanvasDocument } from '../../packages/ir/src/index';
import { createRegistry, defineComponent } from '../../packages/registry/src/index';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { UI_KIT_SOURCES } from '../../packages/ui-kit/src/sources.generated';
import { UI_KIT_CSS } from '../../packages/ui-kit/src/styles';
import { fileInside, outputDir } from './lib';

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
  id: '@linkly/ui-kit',
  version: '0.1.0',
  dependencies: { react: '^19.0.0' },
  source: { files: { ...UI_KIT_SOURCES, 'ui-kit.css': UI_KIT_CSS }, globalCss: ['ui-kit.css'] },
  components: Object.values(manifests).map((m) => defineComponent({ displayName: m.name }, m)),
};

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
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  const project = await generateProject(doc, { registry });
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
