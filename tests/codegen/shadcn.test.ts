// The `shadcn` fixture (T4.9), all 10 shadcn/ui components on one page: what
// the pack puts in the exported project, and a type check of it against the
// real radix-ui, lucide-react, cva and cn types.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import { SHADCN_COMPONENT_NAMES, shadcnPackData } from '../../packages/pack-shadcn/src/index';
import { SHADCN_SOURCES } from '../../packages/pack-shadcn/src/sources.generated';
import type { CanvasDocument } from '../../packages/ir/src/index';
import { createRegistry } from '../../packages/registry/src/index';
import { fixtureRegistry, loadFixture } from '../fixtures-build/generate';
import { formatDiagnostics, SHADCN_PATHS, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const VIEW = 'src/pages/Shadcn/Shadcn.view.tsx';

async function generate(edit: (doc: CanvasDocument) => void = () => {}): Promise<GeneratedProject> {
  const doc = await loadFixture(REPO, 'shadcn');
  edit(doc);
  return generateProject(doc, { registry: await fixtureRegistry(REPO, 'shadcn') });
}
const content = (project: GeneratedProject, path: string): string =>
  project.files.find((f) => f.path === path)?.content ?? '';
const paths = (project: GeneratedProject): string[] => project.files.map((f) => f.path);
const sources = (project: GeneratedProject): Record<string, string> =>
  Object.fromEntries(
    project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
  );

describe('the shadcn fixture', () => {
  it('uses all 10 components and type-checks with 0 diagnostics', async () => {
    const project = await generate();
    for (const { manifest } of shadcnPackData.components) {
      const name = manifest.exportName ?? manifest.name;
      expect(content(project, VIEW)).toContain(`import { ${name} } from '${manifest.importPath}';`);
      expect(content(project, VIEW)).toMatch(new RegExp(`<${name}[\\s>/]`));
    }
    const diagnostics = typecheck(sources(project), { viteClient: true, paths: SHADCN_PATHS });
    expect(formatDiagnostics(diagnostics)).toBe('');
  });

  it('writes the component files, utils and the two root files as they are in the pack', async () => {
    const project = await generate();
    const copied = Object.keys(SHADCN_SOURCES);
    expect(copied).toHaveLength(SHADCN_COMPONENT_NAMES.length + 4);
    expect(paths(project)).toEqual(expect.arrayContaining(copied));
    expect(content(project, 'components.json')).toBe(SHADCN_SOURCES['components.json']);
    expect(content(project, 'postcss.config.mjs')).toContain("'@tailwindcss/postcss': {}");
    expect(content(project, 'src/lib/utils.ts')).toContain(SHADCN_SOURCES['src/lib/utils.ts']);
    expect(JSON.parse(content(project, 'package.json')).dependencies).toMatchObject(
      shadcnPackData.dependencies,
    );
  });

  it('sets shadcn’s variables from the tokens after its CSS, and writes no file with none (boundary)', async () => {
    const project = await generate();
    expect(content(project, 'src/design/pack-vars.css')).toContain(
      ':root:root {\n  --primary: #3366ff;\n  --radius: 8px;\n}\n',
    );
    const css = content(project, 'src/App.tsx')
      .split('\n')
      .filter((line) => line.includes('.css'));
    expect(css.slice(-2)).toEqual([
      "import './styles/shadcn.css';",
      "import './design/pack-vars.css';",
    ]);
    const bare = await generate((doc) => {
      doc.tokens = {};
    });
    expect(paths(bare)).not.toContain('src/design/pack-vars.css');
    expect(content(bare, 'src/App.tsx')).not.toContain('pack-vars');
  });

  it('fails when the pack lacks a file another one imports (error)', async () => {
    const registry = createRegistry();
    for (const pack of (await fixtureRegistry(REPO, 'shadcn')).packs()) {
      const files = { ...pack.source?.files };
      delete files['src/components/ui/button.tsx'];
      registry.registerPack(
        pack.id === 'shadcn' ? { ...pack, source: { ...pack.source, files } } : pack,
      );
    }
    const doc = await loadFixture(REPO, 'shadcn');
    doc.nodes['n_root']!.children = ['n_dialog'];
    const error: unknown = await generateProject(doc, { registry }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('PACK_SOURCE_MISSING');
    expect((error as CodegenError).message).toContain('imports @/components/ui/button');
  });
});
