// A project with a themed pack (T4.0) type-checks the way an exported project
// would: src/design/theme.ts calls a factory, App.tsx passes the theme to the
// provider's themeProp, and the pack's sources resolve through `@/`.
import { describe, expect, it } from 'vitest';
import { generateProject, type GeneratedProject } from '../../packages/codegen/src/index';
import type { CanvasDocument } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
} from '../../packages/registry/src/index';
import { formatDiagnostics, typecheck } from './typecheck';

/** A stand-in for a library's theme factory, copied as a pack source. */
const FACTORY = [
  'export interface Theme {',
  '  palette: { primary: { main: string } };',
  '  shape: { borderRadius: number };',
  '}',
  '',
  'export interface ThemeOptions {',
  '  palette?: { primary?: { main?: string } };',
  '  shape?: { borderRadius?: number };',
  '}',
  '',
  'export function createTheme(options: ThemeOptions): Theme {',
  '  return {',
  "    palette: { primary: { main: options.palette?.primary?.main ?? '#1976d2' } },",
  '    shape: { borderRadius: options.shape?.borderRadius ?? 4 },',
  '  };',
  '}',
  '',
].join('\n');

const PROVIDER = [
  "import type { ReactNode } from 'react';",
  "import type { Theme } from '@/lib/theme';",
  '',
  'export function ThemeProvider({ theme, children }: { theme: Theme; children: ReactNode }) {',
  '  return <div style={{ color: theme.palette.primary.main }}>{children}</div>;',
  '}',
  '',
].join('\n');

const BOX = [
  "import type { ReactNode } from 'react';",
  '',
  'export function Box({ children }: { children?: ReactNode }) {',
  '  return <div>{children}</div>;',
  '}',
  '',
].join('\n');

function themedPack(): ComponentPack {
  return {
    id: 'fake-mui',
    version: '1.0.0',
    dependencies: {},
    components: [
      defineComponent(
        { displayName: 'Box' },
        {
          name: 'Box',
          category: '레이아웃',
          importPath: '@/kit/Box',
          props: {},
          style: { target: 'className' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: false,
        },
      ),
    ],
    providers: [
      { importPath: '@/kit/ThemeProvider', exportName: 'ThemeProvider', themeProp: 'theme' },
    ],
    theme: {
      factory: { importPath: '@/lib/theme', exportName: 'createTheme' },
      map: {
        'palette.primary.main': { token: 'color.primary', type: 'color' },
        'shape.borderRadius': { token: 'radius.md', type: 'number' },
      },
    },
    source: {
      files: {
        'src/kit/Box/index.tsx': BOX,
        'src/kit/ThemeProvider.tsx': PROVIDER,
        'src/lib/theme.ts': FACTORY,
      },
      always: ['src/kit/ThemeProvider.tsx', 'src/lib/theme.ts'],
    },
  };
}

function doc(tokens: CanvasDocument['tokens']): CanvasDocument {
  return {
    schemaVersion: 1,
    pages: { p1: { id: 'p1', name: 'Home', route: '/', root: 'root' } },
    nodes: {
      root: {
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
        children: ['box'],
      },
      box: {
        id: 'box',
        kind: 'instance',
        component: { source: 'pack', pack: 'fake-mui', name: 'Box' },
        props: {},
        layout: { mode: 'none' },
        style: {},
        children: [],
      },
    },
    components: {},
    tokens,
    packs: { 'fake-mui': { version: '1.0.0', adapter: '1.0.0', sha256: '0'.repeat(64) } },
  };
}

const sources = (project: GeneratedProject): Record<string, string> =>
  Object.fromEntries(
    project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
  );

async function generate(tokens: CanvasDocument['tokens']): Promise<GeneratedProject> {
  const registry = createRegistry();
  registry.registerPack(themedPack());
  return generateProject(doc(tokens), { registry });
}

describe('generated project with a themed pack', () => {
  it('type-checks with 0 diagnostics: theme.ts, the themeProp and the copied sources', async () => {
    const project = await generate({
      'color.primary': { type: 'color', value: '#3366ff' },
      'radius.md': { type: 'number', value: 8, unit: 'px' },
    });
    const files = sources(project);
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        'src/design/theme.ts',
        'src/kit/Box/index.tsx',
        'src/kit/ThemeProvider.tsx',
        'src/lib/theme.ts',
      ]),
    );
    expect(files['src/App.tsx']).toContain('<ThemeProvider theme={theme}>');
    const diagnostics = typecheck(files, { viteClient: true });
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it('type-checks with no tokens: the factory gets {} (boundary)', async () => {
    const project = await generate({});
    const files = sources(project);
    expect(files['src/design/theme.ts']).toContain('export const theme = createTheme({});');
    expect(formatDiagnostics(typecheck(files, { viteClient: true }))).toBe('');
  });

  it('the type check is not blind: a theme without the factory fails at the provider', async () => {
    const project = await generate({ 'color.primary': { type: 'color', value: '#3366ff' } });
    const files = {
      ...sources(project),
      'src/design/theme.ts':
        "export const theme = { palette: { primary: { main: '#3366ff' } } };\n",
    };
    const text = formatDiagnostics(typecheck(files, { viteClient: true }));
    expect(text).toContain('src/App.tsx(');
    expect(text).toContain("Property 'shape' is missing");
  });
});
