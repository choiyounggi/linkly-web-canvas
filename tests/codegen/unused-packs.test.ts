// A pack the document pins but no node uses (T4.7) adds nothing to the
// project but its line in linkly.packs.json: no dependencies, provider, theme
// or sources. Uses the real ui-kit and MUI pack data.
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import { BUILTIN_PACK_IDS } from '../../packages/codegen/src/project';
import type { CanvasDocument, CanvasNode, PackRef } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { muiPackData } from '../../packages/pack-mui/src/index';
import { uiKitPackData } from '../../packages/ui-kit/src/data';

const standIns = (data: ComponentPack<null>): ComponentPack => ({
  ...data,
  components: data.components.map(({ manifest }) =>
    defineComponent({ displayName: manifest.name }, manifest),
  ),
});

function registry(): Registry {
  const out = createRegistry();
  out.registerPack(standIns(uiKitPackData));
  out.registerPack(standIns(muiPackData));
  return out;
}

const MUI_PIN: PackRef = { version: muiPackData.version, adapter: '0.1.0', sha256: '0'.repeat(64) };

const instance = (id: string, pack: string, name: string, props: CanvasNode['props']) =>
  ({
    id,
    kind: 'instance',
    component: { source: 'pack', pack, name },
    props,
    layout: { mode: 'none' },
    style: {},
    children: [],
  }) satisfies CanvasNode;

/** One page holding `children`, with the color.primary token MUI's theme maps. */
function doc(children: CanvasNode[], packs?: Record<string, PackRef>): CanvasDocument {
  const root: CanvasNode = {
    id: 'root',
    kind: 'frame',
    props: {},
    layout: {
      mode: 'stack',
      direction: 'column',
      gap: 0,
      align: 'stretch',
      justify: 'start',
      wrap: false,
    },
    style: {},
    children: children.map((child) => child.id),
  };
  return {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name: 'Home', route: '/', root: 'root' } },
    nodes: Object.fromEntries([root, ...children].map((n) => [n.id, n])),
    components: {},
    tokens: { 'color.primary': { type: 'color', value: '#3366ff' } },
    ...(packs !== undefined && { packs }),
  };
}

const heading = instance('heading', uiKitPackData.id, 'Heading', { text: '안녕', level: '1' });
const content = (project: GeneratedProject, path: string): string | undefined =>
  project.files.find((f) => f.path === path)?.content;

describe('a pinned pack no node uses', () => {
  it('adds no MUI dependency, ThemeProvider, theme or wrapper, but stays in linkly.packs.json', async () => {
    const project = await generateProject(doc([heading], { mui: MUI_PIN }), {
      registry: registry(),
    });
    const dependencies = JSON.parse(content(project, 'package.json') ?? '{}').dependencies;
    expect(Object.keys(dependencies)).not.toContain('@mui/material');
    expect(Object.keys(dependencies).filter((name) => name.startsWith('@emotion/'))).toEqual([]);
    expect(content(project, 'src/App.tsx')).not.toContain('ThemeProvider');
    // ui-kit has no theme, so there is no theme.ts at all: nothing of MUI in it either.
    expect(content(project, 'src/design/theme.ts') ?? '').not.toContain('createTheme');
    expect(project.files.filter((f) => f.path.startsWith('src/design/mui/'))).toEqual([]);
    expect(JSON.parse(content(project, 'linkly.packs.json') ?? '{}')).toEqual({
      packs: { mui: MUI_PIN },
    });
  });

  it('once a node uses it, the same pin brings the dependencies, provider and theme in', async () => {
    const button = instance('save', 'mui', 'Button', { label: '저장' });
    const project = await generateProject(doc([heading, button], { mui: MUI_PIN }), {
      registry: registry(),
    });
    const dependencies = JSON.parse(content(project, 'package.json') ?? '{}').dependencies;
    expect(dependencies).toMatchObject({
      '@mui/material': muiPackData.version,
      '@emotion/react': '11.14.0',
      '@emotion/styled': '11.14.1',
    });
    expect(content(project, 'src/App.tsx')).toContain('<ThemeProvider theme={theme}>');
    expect(content(project, 'src/design/theme.ts')).toContain('createTheme(');
  });

  it('the used MUI pack pinned at another version is refused (error)', async () => {
    const button = instance('save', 'mui', 'Button', { label: '저장' });
    const error: unknown = await generateProject(
      doc([heading, button], { mui: { ...MUI_PIN, version: '6.0.0' } }),
      { registry: registry() },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('PACK_NOT_PINNED');
    expect((error as CodegenError).message).toContain(
      `node save uses pack mui: pinned 6.0.0 but registered ${muiPackData.version}`,
    );
  });

  it('with no pins and only ui-kit used: no linkly.packs.json, ui-kit is the built-in pack (boundary)', async () => {
    expect(BUILTIN_PACK_IDS.has(uiKitPackData.id)).toBe(true);
    const project = await generateProject(doc([heading]), { registry: registry() });
    expect(content(project, 'linkly.packs.json')).toBeUndefined();
    expect(content(project, 'package.json')).not.toContain('@mui/material');
  });
});
