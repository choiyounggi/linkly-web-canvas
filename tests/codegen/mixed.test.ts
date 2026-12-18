// The `mixed` fixture (T4.7) generated with the registry `pnpm verify:fixtures`
// uses: ui-kit, MUI and the project pack discovered in fixtures/repos/m4-mixed.
// The page imports each from where it lives, the project component's source
// is copied, and MUI's packages are pinned in package.json.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import { createRegistry, defineComponent, type Registry } from '../../packages/registry/src/index';
import {
  fixtureRegistry,
  loadFixture,
  mixedProjectPack,
  MIXED_REPO,
} from '../fixtures-build/generate';
import { formatDiagnostics, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const VIEW = 'src/pages/Mixed/Mixed.view.tsx';
const MUI_MATERIAL = `${REPO}packages/pack-mui/node_modules/@mui/material`;
const MUI_PATHS = { '@mui/material': [MUI_MATERIAL], '@mui/material/*': [`${MUI_MATERIAL}/*`] };

const content = (project: GeneratedProject, path: string): string | undefined =>
  project.files.find((f) => f.path === path)?.content;
const sources = (project: GeneratedProject): Record<string, string> =>
  Object.fromEntries(
    project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
  );
const importLines = (source: string): string[] =>
  source.split('\n').filter((line) => line.startsWith('import '));

async function generateMixed(registry?: Registry): Promise<GeneratedProject> {
  const doc = await loadFixture(REPO, 'mixed');
  return generateProject(doc, { registry: registry ?? (await fixtureRegistry(REPO, 'mixed')) });
}

describe('the mixed fixture: ui-kit + project pack + MUI', () => {
  it('imports DataGrid from @/components, TextField from @mui/material, the MUI wrappers and ui-kit', async () => {
    const project = await generateMixed();
    const imports = importLines(content(project, VIEW) ?? '');
    expect(imports).toEqual(
      expect.arrayContaining([
        "import { DataGrid } from '@/components/DataGrid';",
        "import { TextField } from '@mui/material';",
        "import { MuiButton } from '@/design/mui/MuiButton';",
        "import { MuiCard } from '@/design/mui/MuiCard';",
        "import { Button } from '@/design/components/Button';",
        "import { Text } from '@/design/components/Text';",
      ]),
    );
  });

  it('copies src/components/DataGrid.tsx from the repo and pins MUI in package.json', async () => {
    const project = await generateMixed();
    const copied = content(project, 'src/components/DataGrid.tsx') ?? '';
    const original = await readFile(`${REPO}${MIXED_REPO}/src/components/DataGrid.tsx`, 'utf8');
    expect(copied.split('\n').slice(2).join('\n')).toBe(original);
    const pkg = JSON.parse(content(project, 'package.json') ?? '{}');
    expect(pkg.dependencies).toMatchObject({
      '@mui/material': '7.3.11',
      '@emotion/react': '11.14.0',
      '@emotion/styled': '11.14.1',
    });
    expect(content(project, 'src/App.tsx')).toContain('<ThemeProvider theme={theme}>');
    expect(JSON.parse(content(project, 'linkly.packs.json') ?? '{}').packs).toHaveProperty(
      'project.version',
      '1.0.0',
    );
  });

  it('type-checks with 0 diagnostics against the real MUI types', async () => {
    const diagnostics = typecheck(sources(await generateMixed()), {
      viteClient: true,
      paths: MUI_PATHS,
    });
    expect(formatDiagnostics(diagnostics)).toBe('');
  });

  it('fails with PACK_SOURCE_MISSING when the project pack lacks the DataGrid source (error)', async () => {
    const registry = await fixtureRegistry(REPO, 'mixed');
    const project = await mixedProjectPack(REPO);
    const broken = createRegistry();
    for (const pack of registry.packs()) {
      broken.registerPack(
        pack.id === project.id
          ? {
              ...pack,
              components: project.components.map(({ manifest }) =>
                defineComponent({ displayName: manifest.name }, manifest),
              ),
              source: { files: {} },
            }
          : pack,
      );
    }
    const error: unknown = await generateMixed(broken).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('PACK_SOURCE_MISSING');
    expect((error as CodegenError).nodeId).toBe('n_grid');
  });

  it('without the DataGrid node, nothing of the project pack is copied (boundary)', async () => {
    const doc = await loadFixture(REPO, 'mixed');
    const root = doc.nodes['n_root'];
    if (root === undefined) throw new Error('mixed has no n_root');
    root.children = root.children.filter((id) => id !== 'n_grid');
    delete doc.nodes['n_grid'];
    const project = await generateProject(doc, { registry: await fixtureRegistry(REPO, 'mixed') });
    expect(project.files.filter((f) => f.path.startsWith('src/components/'))).toEqual([]);
    expect(importLines(content(project, VIEW) ?? '')).not.toContain(
      "import { DataGrid } from '@/components/DataGrid';",
    );
  });
});
