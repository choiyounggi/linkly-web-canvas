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
    expect(page.files).toHaveLength(3);
    for (const file of page.files) {
      await expect(file.content).toMatchFileSnapshot(
        `./__golden__/${fixture}/${basename(file.path)}.snap`,
      );
    }
  });

  it.each(FIXTURES)(
    '%s declares the classes its CSS defines and its view uses',
    async (fixture) => {
      const [view, css, dts] = (await generateOnlyPage(loadFixture(fixture))).files.map(
        (file) => file.content,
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

  it('type-checks every fixture against the ui-kit sources with no diagnostics', async () => {
    const files: Record<string, string> = uiKitSources();
    for (const fixture of FIXTURES) {
      Object.assign(files, asFiles(await generateOnlyPage(loadFixture(fixture))));
    }
    const diagnostics = typecheck(files);
    console.log(`type-check diagnostics: ${diagnostics.length}`);
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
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
    expect(page.files[1]?.content).toBe('');
    expect(formatDiagnostics(typecheck(asFiles(page)))).toBe('');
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
