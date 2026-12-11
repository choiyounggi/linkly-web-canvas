// Component variants in generated code: the variants fixture as golden
// files, and a type check of the whole project the way its own tsconfig would.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateProject, type GeneratedProject } from '../../packages/codegen/src/index';
import { parseDocument, type CanvasDocument } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { UI_KIT_SOURCES } from '../../packages/ui-kit/src/sources.generated';
import { UI_KIT_CSS } from '../../packages/ui-kit/src/styles';
import { formatDiagnostics, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

function loadFixture(): CanvasDocument {
  const text = readFileSync(`${REPO}fixtures/documents/variants.json`, 'utf8');
  const parsed = parseDocument(JSON.parse(text));
  if (!parsed.ok) throw new Error(`variants.json: ${JSON.stringify(parsed.issues)}`);
  return parsed.doc;
}

function uiKitRegistry(): Registry {
  const pack: ComponentPack = {
    id: '@linkly/ui-kit',
    version: '0.1.0',
    dependencies: { react: '^19.0.0' },
    source: { files: { ...UI_KIT_SOURCES, 'ui-kit.css': UI_KIT_CSS }, globalCss: ['ui-kit.css'] },
    components: Object.values(manifests).map((m) => defineComponent({ displayName: m.name }, m)),
  };
  const registry = createRegistry();
  registry.registerPack(pack);
  return registry;
}

const generate = (doc: CanvasDocument) => generateProject(doc, { registry: uiKitRegistry() });

const contentOf = (project: Pick<GeneratedProject, 'files'>, path: string): string => {
  const file = project.files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no ${path}`);
  return file.content;
};

const BADGE = 'src/components/Badge/Badge.tsx';
const VIEW = 'src/pages/Badges/Badges.view.tsx';

describe('component variants in code (variants fixture)', () => {
  it('matches the golden files', async () => {
    const project = await generate(loadFixture());
    const paths = project.files
      .filter((file) => /^src\/(components|pages)\//.test(file.path))
      .map((file) => file.path);
    expect(paths).toContain(BADGE);
    for (const file of project.files) {
      if (!/^src\/(components|pages)\//.test(file.path)) continue;
      await expect(file.content).toMatchFileSnapshot(
        `./__golden__/variants/${basename(file.path)}.snap`,
      );
    }
  });

  it('passes each chosen option to its instance, in a page and in a component', async () => {
    const project = await generate(loadFixture());
    const view = contentOf(project, VIEW);
    expect(view).toContain('<Badge label="크고 위험" size="lg" tone="danger" />');
    expect(view).toContain('<Badge tone="danger" />');
    expect(view).toContain('<Badge />');
    expect(contentOf(project, 'src/components/StatusBar/StatusBar.tsx')).toContain(
      '<Badge label="정상" size="sm" />',
    );
  });

  it('type-checks the whole project with its own tsconfig settings, no diagnostics', async () => {
    const files = Object.fromEntries(
      (await generate(loadFixture())).files.map((f) => [f.path, f.content]),
    );
    expect(formatDiagnostics(typecheck(files, { viteClient: true }))).toBe('');
  });

  it('the type check is not blind: an option the axis lacks fails', async () => {
    const project = await generate(loadFixture());
    const files = Object.fromEntries(project.files.map((f) => [f.path, f.content]));
    files[VIEW] = (files[VIEW] as string).replace('size="sm"', 'size="xl"');
    expect(formatDiagnostics(typecheck(files, { viteClient: true }))).toContain(
      `'"xl"' is not assignable`,
    );
  });
});
