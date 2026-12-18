// A project using all 10 MUI pack components (T4.5) type-checks against the
// real @mui/material types: the types come from packages/pack-mui's
// devDependency through `paths`, the wrappers are copied from the pack source,
// src/design/theme.ts calls createTheme and App.tsx passes it to ThemeProvider.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generateProject,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import type { CanvasDocument, CanvasNode } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { MUI_SOURCES } from '../../packages/pack-mui/src/sources.generated';
import { muiPackData } from '../../packages/pack-mui/src/index';
import { uiKitPackData } from '../../packages/ui-kit/src/data';
import { formatDiagnostics, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const MUI_MATERIAL = `${REPO}packages/pack-mui/node_modules/@mui/material`;
/** @mui/material from pack-mui's devDependency; its own imports resolve next to its real path. */
const MUI_PATHS = { '@mui/material': [MUI_MATERIAL], '@mui/material/*': [`${MUI_MATERIAL}/*`] };

/** A pack with stand-in components (codegen reads manifests only). */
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

const instance = (
  id: string,
  name: string,
  props: CanvasNode['props'],
  extra: Partial<CanvasNode> = {},
): CanvasNode => ({
  id,
  kind: 'instance',
  component: { source: 'pack', pack: 'mui', name },
  props,
  layout: { mode: 'none' },
  style: {},
  children: [],
  ...extra,
});

const textNode = (id: string, text: string): CanvasNode => ({
  id,
  kind: 'text',
  tag: 'p',
  text,
  props: {},
  layout: { mode: 'none' },
  style: {},
  children: [],
});

const LABEL_VALUES = [
  { label: '관리자', value: 'admin' },
  { label: '멤버', value: 'member' },
];

/** Every MUI component once, with events and data, plus a ui-kit Heading. */
function muiDoc(tokens: CanvasDocument['tokens']): CanvasDocument {
  const nodes: CanvasNode[] = [
    {
      id: 'heading',
      kind: 'instance',
      component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Heading' },
      props: { text: 'MUI', level: '1' },
      layout: { mode: 'none' },
      style: {},
      children: [],
    },
    instance(
      'save',
      'Button',
      { label: '저장', variant: 'outlined', color: 'secondary', size: 'small' },
      { events: { onClick: 'onSave' } },
    ),
    instance(
      'email',
      'TextField',
      { label: '이메일', placeholder: 'jane@example.com', variant: 'filled', size: 'small' },
      { events: { onChange: 'onEmailChange' } },
    ),
    instance(
      'role',
      'Select',
      { label: '역할', options: LABEL_VALUES, value: 'admin' },
      { events: { onChange: 'onRoleChange' } },
    ),
    instance('agree', 'Checkbox', { checked: true }, { events: { onChange: 'onAgreeChange' } }),
    instance('notify', 'Switch', { disabled: true }, { events: { onChange: 'onNotifyChange' } }),
    instance('card', 'Card', {}, { children: ['cardText'] }),
    textNode('cardText', '카드 내용'),
    instance('users', 'Table', {
      columns: [
        { key: 'name', header: '이름' },
        { key: 'email', header: '이메일' },
      ],
      rows: { bind: 'users', sample: [{ name: 'Jane Doe', email: 'jane@example.com' }] },
      emptyText: '사용자가 없습니다',
    }),
    instance('confirm', 'Dialog', { open: false, title: '확인' }, { children: ['dialogText'] }),
    textNode('dialogText', '정말 지울까요?'),
    instance(
      'tabs',
      'Tabs',
      { items: LABEL_VALUES, value: 'member' },
      { events: { onChange: 'onTabChange' } },
    ),
    instance(
      'chip',
      'Chip',
      { label: '새 글', color: 'primary', variant: 'outlined' },
      { events: { onClick: 'onChipClick' } },
    ),
  ];
  const nested = new Set(['cardText', 'dialogText']);
  const root: CanvasNode = {
    id: 'root',
    kind: 'frame',
    props: {},
    layout: {
      mode: 'stack',
      direction: 'column',
      gap: 8,
      align: 'stretch',
      justify: 'start',
      wrap: false,
    },
    style: {},
    children: nodes.map((node) => node.id).filter((id) => !nested.has(id)),
  };
  return {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name: 'Home', route: '/', root: 'root' } },
    nodes: Object.fromEntries([root, ...nodes].map((node) => [node.id, node])),
    components: {},
    tokens,
    packs: { mui: { version: muiPackData.version, adapter: '0.1.0', sha256: '0'.repeat(64) } },
  };
}

const TOKENS: CanvasDocument['tokens'] = {
  'color.primary': { type: 'color', value: '#3366ff' },
  'color.secondary': { type: 'color', value: 'rgb(220, 0, 78)' },
  'color.danger': { type: 'color', value: '#d32f2f' },
  'color.text': { type: 'color', value: '#1f2328' },
  'color.background': { type: 'color', value: '#ffffff' },
  'color.surface': { type: 'color', value: 'hsl(220, 20%, 97%)' },
  'radius.md': { type: 'number', value: 8, unit: 'px' },
  'font.body': { type: 'string', value: 'Inter, sans-serif' },
  'font.size.base': { type: 'number', value: 14, unit: 'px' },
};

const generate = (tokens = TOKENS): Promise<GeneratedProject> =>
  generateProject(muiDoc(tokens), { registry: registry() });

const sources = (project: GeneratedProject): Record<string, string> =>
  Object.fromEntries(
    project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
  );

const WRAPPERS = ['Button', 'Card', 'Chip', 'Dialog', 'Select', 'Table', 'Tabs'].map(
  (name) => `src/design/mui/Mui${name}.tsx`,
);

describe('generated project with the MUI pack', () => {
  it('uses all 10 MUI components and type-checks against @mui/material with 0 diagnostics', async () => {
    const project = await generate();
    const files = sources(project);
    const view = files['src/pages/Home/Home.view.tsx'] ?? '';
    expect(view).toContain("import { Checkbox, Switch, TextField } from '@mui/material';");
    for (const name of ['Button', 'Card', 'Chip', 'Dialog', 'Select', 'Table', 'Tabs']) {
      expect(view).toContain(`import { Mui${name} } from '@/design/mui/Mui${name}';`);
      expect(view).toMatch(new RegExp(`<Mui${name}[\\s>/]`));
    }
    for (const name of ['Checkbox', 'Switch', 'TextField']) {
      expect(view).toMatch(new RegExp(`<${name}\\s`));
    }
    const diagnostics = typecheck(files, { viteClient: true, paths: MUI_PATHS });
    console.log(`MUI project type-check diagnostics: ${diagnostics.length}`);
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it('writes theme.ts with createTheme and wraps the app in ThemeProvider theme={theme}', async () => {
    const project = await generate();
    const files = sources(project);
    const theme = files['src/design/theme.ts'] ?? '';
    expect(theme).toContain("import { createTheme } from '@mui/material/styles';");
    expect(theme).toContain('createTheme(');
    expect(theme).toContain("primary: { main: '#3366ff' }");
    expect(theme).toContain("typography: { fontFamily: 'Inter, sans-serif', fontSize: 14 }");
    expect(files['src/App.tsx']).toContain("import { ThemeProvider } from '@mui/material/styles';");
    expect(files['src/App.tsx']).toContain('<ThemeProvider theme={theme}>');
    const pkg = JSON.parse(project.files.find((f) => f.path === 'package.json')?.content ?? '{}');
    expect(pkg.dependencies).toMatchObject({
      '@mui/material': '7.3.11',
      '@emotion/react': '11.14.0',
      '@emotion/styled': '11.14.1',
    });
  });

  it('copies the 7 wrapper sources as they are in the pack', async () => {
    const project = await generate();
    const copied = project.files.filter((f) => f.path.startsWith('src/design/mui/'));
    expect(copied.map((f) => f.path)).toEqual(WRAPPERS);
    for (const file of copied) {
      const body = file.content.split('\n').slice(2).join('\n');
      expect(body, file.path).toBe(MUI_SOURCES[file.path.slice('src/design/'.length)]);
    }
  });

  it('with no tokens, theme.ts passes {} to createTheme and still type-checks (boundary)', async () => {
    const project = await generate({});
    const files = sources(project);
    expect(files['src/design/theme.ts']).toContain('export const theme = createTheme({});');
    expect(formatDiagnostics(typecheck(files, { viteClient: true, paths: MUI_PATHS }))).toBe('');
  });

  it('refuses a color token MUI cannot compute with INVALID_THEME_TOKEN (error)', async () => {
    const tokens = { ...TOKENS, 'color.primary': { type: 'color', value: 'red' } as const };
    const error = await generate(tokens).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('INVALID_THEME_TOKEN');
    expect((error as CodegenError).message).toContain('color.primary');
  });

  it('the type check sees the real MUI types (it is not blind)', async () => {
    const files = {
      ...sources(await generate()),
      'src/Bad.tsx': [
        "import { Checkbox } from '@mui/material';",
        "import { MuiTabs } from '@/design/mui/MuiTabs';",
        'export const A = () => <Checkbox checked="yes" />;',
        'export const B = () => <MuiTabs onChange={(value: number) => value} />;',
        '',
      ].join('\n'),
    };
    const text = formatDiagnostics(typecheck(files, { viteClient: true, paths: MUI_PATHS }));
    expect(text).toContain('src/Bad.tsx(3,');
    expect(text).toContain("Type 'string' is not assignable to type 'boolean");
    expect(text).toContain('src/Bad.tsx(4,');
    const withoutPaths = formatDiagnostics(typecheck(sources(await generate())));
    expect(withoutPaths).toContain("Cannot find module '@mui/material'");
  });
});
