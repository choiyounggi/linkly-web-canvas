// Generates the fixture documents with the real ui-kit manifests, keeps the
// output as golden files and type-checks it against the real component sources.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TAGS,
  CodegenError,
  generatePage,
  type GeneratedPage,
} from '../../packages/codegen/src/index';
import { isVoidTag as codegenIsVoidTag } from '../../packages/codegen/src/tags';
import { parseDocument, type CanvasDocument } from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentManifest,
  type Registry,
} from '../../packages/registry/src/index';
import {
  ALLOWED_TAGS as RENDERER_ALLOWED_TAGS,
  isVoidTag as rendererIsVoidTag,
} from '../../packages/renderer/src/tags';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { formatDiagnostics, OPTIONS, typecheck, uiKitSources } from './typecheck';

const FIXTURES = ['login', 'dashboard', 'table', 'responsive', 'states'] as const;
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURE_DIR = `${REPO}fixtures/documents/`;

function loadFixture(name: string): CanvasDocument {
  const parsed = parseDocument(JSON.parse(readFileSync(`${FIXTURE_DIR}${name}.json`, 'utf8')));
  if (!parsed.ok) throw new Error(`${name}.json: ${JSON.stringify(parsed.issues)}`);
  return parsed.doc;
}

/** codegen reads manifests only, so the components are stand-ins (no React in this test). */
function registryWith(extra: { id: string; manifests: ComponentManifest[] }[] = []): Registry {
  const registry = createRegistry();
  for (const pack of [{ id: '@linkly/ui-kit', manifests: Object.values(manifests) }, ...extra]) {
    registry.registerPack({
      id: pack.id,
      version: '0.1.0',
      dependencies: {},
      components: pack.manifests.map((m) => defineComponent({ displayName: m.name }, m)),
    });
  }
  return registry;
}

async function generateOnlyPage(doc: CanvasDocument, registry = registryWith()) {
  const [pageId] = Object.keys(doc.pages);
  return generatePage(doc, pageId as string, { registry });
}

const asFiles = (page: GeneratedPage): Record<string, string> =>
  Object.fromEntries(page.files.map((file) => [file.path, file.content]));

describe('codegen golden files (ui-kit)', () => {
  it.each(FIXTURES)('%s matches its golden files', async (fixture) => {
    const page = await generateOnlyPage(loadFixture(fixture));
    expect(page.files.map((file) => file.kind)).toEqual([
      'generated',
      'generated',
      'generated',
      'developer',
    ]);
    for (const file of page.files) {
      await expect(file.content).toMatchFileSnapshot(
        `./__golden__/${fixture}/${basename(file.path)}.snap`,
      );
    }
  });

  it.each(FIXTURES)(
    '%s declares the classes its CSS defines and its view uses',
    async (fixture) => {
      const [view, css, dts] = (await generateOnlyPage(loadFixture(fixture))).files.map((file) =>
        file.content.split('\n').slice(2).join('\n'),
      );
      const fromView = new Set([...(view ?? '').matchAll(/\bstyles\.(\w+)/g)].map((m) => m[1]));
      const fromCss = new Set(
        [...(css ?? '').matchAll(/(?:^|\s)\.([A-Za-z_]\w*)/gm)].map((m) => m[1]),
      );
      const keys = [...(dts ?? '').matchAll(/readonly (\w+): string;/g)].map((m) => m[1]);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys).toEqual([...keys].sort());
      expect(new Set(keys)).toEqual(fromCss);
      expect(new Set(keys)).toEqual(fromView);
    },
  );

  it('type-checks with the compilerOptions of tsconfig.base.json', () => {
    const base = JSON.parse(readFileSync(`${REPO}tsconfig.base.json`, 'utf8')) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(base.compilerOptions['noUncheckedIndexedAccess']).toBe(true);
    expect(base.compilerOptions['exactOptionalPropertyTypes']).toBe(true);
    expect(OPTIONS.strict).toBe(true);
    expect(OPTIONS.noUncheckedIndexedAccess).toBe(true);
    expect(OPTIONS.exactOptionalPropertyTypes).toBe(true);
    expect(OPTIONS.verbatimModuleSyntax).toBe(true);
    expect(OPTIONS.jsx).toBe(ts.JsxEmit.ReactJSX);
  });

  it('type-checks every fixture, developer files included, with no diagnostics', async () => {
    const files: Record<string, string> = uiKitSources();
    for (const fixture of FIXTURES) {
      Object.assign(files, asFiles(await generateOnlyPage(loadFixture(fixture))));
    }
    const developerFiles = Object.keys(files).filter((path) => /\/(\w+)\/\1\.tsx$/.test(path));
    expect(developerFiles).toHaveLength(FIXTURES.length);
    const diagnostics = typecheck(files);
    console.log(`type-check diagnostics: ${diagnostics.length}`);
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it.each(FIXTURES)('%s has no any in its view or developer file', async (fixture) => {
    const page = await generateOnlyPage(loadFixture(fixture));
    const tsx = page.files.filter((file) => file.path.endsWith('.tsx'));
    expect(tsx).toHaveLength(2);
    for (const file of tsx) expect(file.content, file.path).not.toMatch(/\bany\b/);
  });

  it('the any check finds an any (it is not blind)', () => {
    expect('onX?: (...args: any[]) => void;').toMatch(/\bany\b/);
    expect('company: string;').not.toMatch(/\bany\b/);
  });

  it('applies both flags, and the .d.ts types styles.x as string', async () => {
    const files = asFiles(await generateOnlyPage(loadFixture('login')));
    const probe = {
      'src/pages/Login/Probe.ts': [
        "import styles from './Login.module.css';",
        'export const cls: string = styles.loginForm;',
        'export const optional: { a?: string } = { a: undefined };',
        '',
      ].join('\n'),
    };
    const withTypes = formatDiagnostics(typecheck({ ...files, ...probe }));
    expect(withTypes).toContain('Probe.ts(3,14): error TS2375'); // exactOptionalPropertyTypes
    expect(withTypes).not.toContain('Probe.ts(2,');
    const withoutTypes = Object.fromEntries(
      Object.entries(files).filter(([path]) => !path.endsWith('.d.ts')),
    );
    const wildcardOnly = formatDiagnostics(typecheck({ ...withoutTypes, ...probe }));
    // noUncheckedIndexedAccess on the wildcard's index signature.
    expect(wildcardOnly).toContain(
      "Probe.ts(2,14): error TS2322: Type 'string | undefined' is not assignable to type 'string'.",
    );
  });

  it('type-check catches a wrong prop type (the checker is not blind)', () => {
    const bad = [
      "import { Button } from '@/design/components/Button';",
      'export const Bad = () => <Button label={1} />;',
      '',
    ].join('\n');
    const diagnostics = typecheck({ ...uiKitSources(), 'src/Bad.tsx': bad });
    expect(formatDiagnostics(diagnostics)).toContain("Type 'number' is not assignable");
  });

  it('aliases a second Button from another path and the result type-checks', async () => {
    const vendor = {
      id: 'vendor',
      manifests: [{ ...manifests.Button, importPath: '@/vendor/Button' } as ComponentManifest],
    };
    const doc = loadFixture('login');
    doc.nodes['n_vendor'] = {
      ...(doc.nodes['n_submit'] as CanvasDocument['nodes'][string]),
      id: 'n_vendor',
      component: { source: 'pack', pack: 'vendor', name: 'Button' },
      events: {},
      meta: {},
    };
    (doc.nodes['n_form'] as CanvasDocument['nodes'][string]).children.push('n_vendor');
    const page = await generateOnlyPage(doc, registryWith([vendor]));
    const view = page.files[0]?.content ?? '';
    expect(view).toContain("import { Button } from '@/design/components/Button';");
    expect(view).toContain("import { Button as Button2 } from '@/vendor/Button';");
    expect(view).toMatch(/<Button2\s/);
    const vendorButton = [
      'export function Button(props: { label?: string; type?: string; size?: string; className?: string }) {',
      '  return <button className={props.className}>{props.label}</button>;',
      '}',
      '',
    ].join('\n');
    const diagnostics = typecheck({
      ...uiKitSources(),
      ...asFiles(page),
      'src/vendor/Button.tsx': vendorButton,
    });
    expect(formatDiagnostics(diagnostics)).toBe('');
  });

  it('gives an empty page one <main /> that type-checks', async () => {
    const doc = loadFixture('login');
    const root = doc.nodes['n_root'] as CanvasDocument['nodes'][string];
    doc.nodes = { n_root: { ...root, children: [], style: {}, layout: { mode: 'none' } } };
    const page = await generateOnlyPage(doc);
    expect(page.files[0]?.content).toContain('return <main />;');
    expect(page.files[1]?.content).toMatch(
      /^\/\* 자동 생성 파일\. 캔버스에서 수정하세요\. \*\/\n\/\* lc-hash: [0-9a-f]{16} \*\/\n$/,
    );
    expect(formatDiagnostics(typecheck(asFiles(page)))).toBe('');
  });

  it('types the states bindings and events from the ui-kit manifests', async () => {
    const view = (await generateOnlyPage(loadFixture('states'))).files[0]?.content ?? '';
    expect(view).toContain(
      [
        'export interface ProfileSettingsViewProps {',
        '  onNicknameChange?: (value: string) => void;',
        '  onSubmit?: () => void;',
        '  saving: boolean;',
        '  user: { name: string; nickname: string };',
        '}',
      ].join('\n'),
    );
  });

  it('types bound table data as arrays and a bound heading level as its options', async () => {
    const doc = loadFixture('table');
    const table = doc.nodes['n_table'] as CanvasDocument['nodes'][string];
    table.props = { ...table.props, columns: { bind: 'columns' }, rows: { bind: 'users' } };
    const heading = Object.values(doc.nodes).find(
      (n) => n.component?.source === 'pack' && n.component.name === 'Heading',
    ) as CanvasDocument['nodes'][string];
    heading.props = { ...heading.props, level: { bind: 'level' } };
    const page = await generateOnlyPage(doc);
    const view = page.files[0]?.content ?? '';
    expect(view).toContain('  columns: Array<{ key: string; header: string }>;');
    expect(view).toContain("  level: '1' | '2' | '3' | '4' | '5' | '6';");
    expect(view).toContain('  users: Array<Record<string, unknown>>;');
    expect(view).toContain('rows={props.users}');
    // The bound table still fits ui-kit's TableColumn[] and TableRow[].
    expect(formatDiagnostics(typecheck({ ...uiKitSources(), ...asFiles(page) }))).toBe('');
    const developer = page.files[3]?.content ?? '';
    // Heading's level defaults to '2' in its manifest: the example is what the canvas shows.
    expect(developer).toContain("const level: UserListViewProps['level'] = '2';");
    expect(developer).toContain("const users: UserListViewProps['users'] = [];");
  });

  it('types table rows bound with example data: inferred, and from the columns when empty', async () => {
    const page = await generateOnlyPage(loadFixture('table'));
    const view = page.files[0]?.content ?? '';
    expect(view).toContain('  users: Array<{ name: string; email: string; role: string }>;');
    expect(view).toContain('  archivedUsers: Array<{ name: string; email: string }>;');
    // The typed rows and the developer file's sample rows fit ui-kit's TableRow[].
    expect(formatDiagnostics(typecheck({ ...uiKitSources(), ...asFiles(page) }))).toBe('');
    const developer = page.files[3]?.content ?? '';
    expect(developer).toContain("const archivedUsers: UserListViewProps['archivedUsers'] = [];");
    expect(developer).toContain("{ name: 'Jane Doe', email: 'jane@example.com', role: '관리자' },");
    // A sample that does not fit the columns' rows is refused before any code is written.
    const doc = loadFixture('table');
    const table = doc.nodes['n_table'] as CanvasDocument['nodes'][string];
    table.props = { ...table.props, rows: { bind: 'users', sample: [{ id: 1 }, { id: 'x' }] } };
    await expect(generateOnlyPage(doc)).rejects.toMatchObject({ code: 'INVALID_SAMPLE' });
  });

  it('writes the example from a use typed like the merged type, so one binding used twice type-checks', async () => {
    // Card's `user` has no fields (`{}` types it Record<string, unknown>); Profile's has
    // `name`. The binding narrows to `{ name: string }`, which Card's `{}` does not fit.
    const userProp = (fields?: { name: 'string' }) => ({
      type: 'data' as const,
      label: '사용자',
      shape: 'object' as const,
      ...(fields !== undefined && { fields }),
    });
    const vendor = {
      id: 'vendor',
      manifests: [
        {
          ...manifests.Table,
          name: 'Card',
          importPath: '@/vendor/Card',
          props: { user: userProp() },
        },
        {
          ...manifests.Table,
          name: 'Profile',
          importPath: '@/vendor/Profile',
          props: { user: userProp({ name: 'string' }) },
        },
      ] as ComponentManifest[],
    };
    const doc = loadFixture('table');
    const base = doc.nodes['n_table'] as CanvasDocument['nodes'][string];
    const add = (id: string, name: string, user: unknown) => {
      doc.nodes[id] = {
        ...base,
        id,
        component: { source: 'pack', pack: 'vendor', name },
        props: { user } as CanvasDocument['nodes'][string]['props'],
        meta: {},
      };
      (doc.nodes['n_root'] as CanvasDocument['nodes'][string]).children.push(id);
    };
    add('n_card', 'Card', { bind: 'user', sample: {} });
    add('n_profile', 'Profile', { bind: 'user' });
    const page = await generateOnlyPage(doc, registryWith([vendor]));
    expect(page.files[0]?.content).toContain('  user: { name: string };');
    expect(page.files[3]?.content).toContain(
      "const user: UserListViewProps['user'] = { name: '' };",
    );
    const component = (name: string, type: string) =>
      [
        `export function ${name}(props: { user: ${type}; className?: string }) {`,
        '  return <div className={props.className}>{Object.keys(props.user).length}</div>;',
        '}',
        '',
      ].join('\n');
    const diagnostics = typecheck({
      ...uiKitSources(),
      ...asFiles(page),
      'src/vendor/Card.tsx': component('Card', 'Record<string, unknown>'),
      'src/vendor/Profile.tsx': component('Profile', '{ name: string }'),
    });
    expect(formatDiagnostics(diagnostics)).toBe('');
  });

  it('gives a path bound as an enum and as text the enum, keeps a number binding, and type-checks', async () => {
    const doc = loadFixture('dashboard');
    const nodeAt = (id: string) => doc.nodes[id] as CanvasDocument['nodes'][string];
    // One path for Heading's level (an enum) and Text's text (text): `level` must fit both.
    nodeAt('n_users_value').props = { ...nodeAt('n_users_value').props, level: { bind: 'level' } };
    nodeAt('n_users_label').props = { text: { bind: 'level' } };
    doc.nodes['n_note'] = {
      ...nodeAt('n_orders_label'),
      id: 'n_note',
      component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Textarea' },
      props: { rows: { bind: 'noteRows' } },
      events: {},
      meta: {},
    };
    nodeAt('n_card_orders').children.push('n_note');
    const page = await generateOnlyPage(doc);
    for (const file of page.files) {
      await expect(file.content).toMatchFileSnapshot(
        `./__golden__/binds/${basename(file.path)}.snap`,
      );
    }
    const [view, , , developer] = page.files.map((file) => file.content);
    expect(view).toContain("  level: '1' | '2' | '3' | '4' | '5' | '6';");
    expect(view).toContain('  noteRows: number;');
    // Examples are the manifest defaults the canvas shows: Heading's level '2' (Text's default
    // text is not one of the level options, so it is passed over) and Textarea's rows 3.
    expect(developer).toContain("const level: DashboardViewProps['level'] = '2';");
    expect(developer).toContain("const noteRows: DashboardViewProps['noteRows'] = 3;");
    // The developer file's example values are checked too.
    const diagnostics = typecheck({ ...uiKitSources(), ...asFiles(page) });
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it('rejects a ui-kit event whose signature is not a function type', async () => {
    const broken = {
      id: 'broken',
      manifests: [
        { ...manifests.Button, props: { onClick: { type: 'event', signature: 'string' } } },
      ] as ComponentManifest[],
    };
    const doc = loadFixture('login');
    const submit = doc.nodes['n_submit'] as CanvasDocument['nodes'][string];
    submit.component = { source: 'pack', pack: 'broken', name: 'Button' };
    const error: unknown = await generateOnlyPage(doc, registryWith([broken])).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('INVALID_EVENT_SIGNATURE');
    expect((error as CodegenError).nodeId).toBe('n_submit');
  });

  it('names the node whose component is not in the ui-kit pack', async () => {
    const doc = loadFixture('login');
    const title = doc.nodes['n_title'] as CanvasDocument['nodes'][string];
    title.component = { source: 'pack', pack: '@linkly/ui-kit', name: 'Carousel' };
    const error: unknown = await generateOnlyPage(doc).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodegenError);
    expect((error as CodegenError).code).toBe('COMPONENT_NOT_FOUND');
    expect((error as CodegenError).nodeId).toBe('n_title');
  });
});

describe('codegen tag rules', () => {
  it('allows exactly the tags the renderer allows', () => {
    expect([...ALLOWED_TAGS].sort()).toEqual([...RENDERER_ALLOWED_TAGS].sort());
    expect(ALLOWED_TAGS.size).toBeGreaterThan(0);
  });

  it('treats the same tags as void', () => {
    for (const tag of ALLOWED_TAGS) expect(codegenIsVoidTag(tag)).toBe(rendererIsVoidTag(tag));
    expect(codegenIsVoidTag('img')).toBe(true);
  });

  it('treats an unknown tag as non-void in both', () => {
    expect(codegenIsVoidTag('marquee')).toBe(false);
    expect(rendererIsVoidTag('marquee')).toBe(false);
  });
});
