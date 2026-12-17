// @vitest-environment node
// Node, not jsdom: codegen hashes with Web Crypto, and fflate's Uint8Arrays must
// share one realm with the test's.
import type { CanvasDocument, CanvasNode } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { smallDocument } from '../store/testDocument';
import { handleRequest, toFailure, ZIP_ROOT } from './handleRequest';
import type { CodegenResponse, GenerateSuccess, ZipSuccess } from './protocol';

const button = (id: string, label: string, name = 'Button'): CanvasNode => ({
  id,
  kind: 'instance',
  component: { source: 'pack', pack: '@linkly/ui-kit', name },
  props: { label },
  layout: { mode: 'none' },
  style: {},
  children: [],
});

/** smallDocument with a ui-kit Button (or `name`) as the root's last child. */
function withButton(label: string, name?: string): CanvasDocument {
  const doc = smallDocument();
  const root = doc.nodes['root'] as CanvasNode;
  return {
    ...doc,
    nodes: {
      ...doc.nodes,
      root: { ...root, children: [...root.children, 'btn'] },
      btn: button('btn', label, name),
    },
  };
}

function generated(response: CodegenResponse): GenerateSuccess {
  if (!response.ok || !('files' in response)) throw new Error(JSON.stringify(response));
  return response;
}

function zipped(response: CodegenResponse): ZipSuccess {
  if (!response.ok || !('zip' in response)) throw new Error(JSON.stringify(response));
  return response;
}

const originalTz = process.env['TZ'];
afterEach(() => {
  if (originalTz === undefined) delete process.env['TZ'];
  else process.env['TZ'] = originalTz;
});

describe('handleRequest generate', () => {
  it('returns the project files sorted by path, and the page view file', async () => {
    const response = generated(
      await handleRequest({ id: 7, kind: 'generate', doc: withButton('Sign in') }),
    );
    expect(response.id).toBe(7);
    const paths = response.files.map((file) => file.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toContain('src/App.tsx');
    expect(paths).toContain('src/design/components/Button.tsx');
    expect(response.views).toEqual({ page_home: 'src/pages/Home/Home.view.tsx' });
    const view = response.files.find((file) => file.path === 'src/pages/Home/Home.view.tsx');
    expect(view?.content).toContain('Sign in');
    expect(response.files.find((file) => file.path === 'index.html')?.kind).toBe('developer');
  });

  it('names, for every page, a view file the project really has (watches codegen path drift)', async () => {
    const base = smallDocument();
    const frame = base.nodes['b'] as CanvasNode;
    const pages = [
      ['p_home', 'Home', '/'],
      ['p_about', 'About us', '/about'],
      ['p_contact', 'Contact', '/contact'],
    ] as const;
    const doc: CanvasDocument = {
      ...base,
      pages: Object.fromEntries(
        pages.map(([id, name, route]) => [id, { id, name, route, root: `${id}_root` }]),
      ),
      nodes: Object.fromEntries(
        pages.map(([id]) => [`${id}_root`, { ...frame, id: `${id}_root` }]),
      ),
    };
    const response = generated(await handleRequest({ id: 8, kind: 'generate', doc }));
    const paths = new Set(response.files.map((file) => file.path));
    expect(Object.keys(response.views).sort()).toEqual(pages.map(([id]) => id).sort());
    for (const [pageId] of pages) {
      const view = response.views[pageId];
      expect(view, pageId).toMatch(/\.view\.tsx$/);
      expect(paths.has(view as string), `${pageId} → ${view}`).toBe(true);
    }
    expect(new Set(Object.values(response.views)).size).toBe(3);
  });

  it('writes state rules without the canvas-only data-lc-force selector', async () => {
    const doc = withButton('Go');
    doc.nodes['btn'] = {
      ...(doc.nodes['btn'] as CanvasNode),
      style: { background: '#ffffff', color: '#000000' },
      states: {
        hover: { background: '#eeeeee' },
        disabled: { opacity: 0.5 },
        // Equal to the base, and no earlier state sets color: no rule.
        active: { color: '#000000' },
      },
    };
    const { files } = generated(await handleRequest({ id: 1, kind: 'generate', doc }));
    const css = files
      .filter((file) => file.path.endsWith('.css'))
      .map((file) => file.content)
      .join('\n');
    expect(css).toMatch(/:hover \{\n {2}background: #eeeeee;\n\}/);
    expect(css).toContain(':disabled, .');
    expect(css).not.toContain(':active');
    expect(files.some((file) => file.content.includes('data-lc-force'))).toBe(false);
  });

  it('fails with the node for a component the registry does not have', async () => {
    const response = await handleRequest({
      id: 1,
      kind: 'generate',
      doc: withButton('x', 'Missing'),
    });
    expect(response).toEqual({
      id: 1,
      ok: false,
      error: {
        code: 'COMPONENT_NOT_FOUND',
        message: expect.stringContaining('@linkly/ui-kit/Missing') as unknown as string,
        nodeId: 'btn',
      },
    });
  });

  it('gives a document with no page the app files and no views', async () => {
    const doc: CanvasDocument = { ...smallDocument(), pages: {}, nodes: {} };
    const response = generated(await handleRequest({ id: 2, kind: 'generate', doc }));
    expect(response.views).toEqual({});
    expect(response.files.map((file) => file.path)).toContain('src/App.tsx');
    expect(response.files.some((file) => file.path.endsWith('.view.tsx'))).toBe(false);
  });

  it('turns an unexpected throw into INTERNAL', async () => {
    const response = await handleRequest({
      id: 3,
      kind: 'generate',
      doc: null as unknown as CanvasDocument,
    });
    expect(response.ok).toBe(false);
    expect(!response.ok && response.error.code).toBe('INTERNAL');
    expect(toFailure('plain string')).toEqual({ code: 'INTERNAL', message: 'plain string' });
  });

  it('refuses a request kind it does not know', async () => {
    const response = await handleRequest({
      id: 4,
      kind: 'other' as 'zip',
      doc: smallDocument(),
    });
    expect(response).toEqual({
      id: 4,
      ok: false,
      error: { code: 'INTERNAL', message: 'unknown request kind other' },
    });
  });
});

describe('handleRequest zip', () => {
  it('zips every file under linkly-app/ with the generated package.json', async () => {
    const doc = withButton('Sign in');
    const files = generated(await handleRequest({ id: 1, kind: 'generate', doc })).files;
    const { zip } = zipped(await handleRequest({ id: 2, kind: 'zip', doc }));
    const entries = unzipSync(zip);
    expect(Object.keys(entries).sort()).toEqual(files.map((f) => `${ZIP_ROOT}/${f.path}`).sort());
    const pkg = JSON.parse(strFromU8(entries[`${ZIP_ROOT}/package.json`] as Uint8Array)) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['react']).toBeDefined();
    expect(pkg.dependencies['react-router']).toBeDefined();
    expect(strFromU8(entries[`${ZIP_ROOT}/src/pages/Home/Home.view.tsx`] as Uint8Array)).toContain(
      'Sign in',
    );
  });

  it('gives the same bytes for the same document, in any time zone', async () => {
    const doc = withButton('Same');
    process.env['TZ'] = 'Asia/Seoul';
    const first = zipped(await handleRequest({ id: 1, kind: 'zip', doc })).zip;
    const second = zipped(await handleRequest({ id: 2, kind: 'zip', doc })).zip;
    // West of Greenwich, 1980-01-01T00:00Z is still 1979: the local date must be used.
    process.env['TZ'] = 'America/Los_Angeles';
    const west = zipped(await handleRequest({ id: 3, kind: 'zip', doc })).zip;
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual(first);
    expect(west).toEqual(first);
    // The first local header's DOS time and date: 00:00:00, 1980-01-01.
    const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(10, true)).toBe(0);
    expect(view.getUint16(12, true)).toBe((0 << 9) | (1 << 5) | 1);
  });

  it('fails the zip with the node for a component the registry does not have', async () => {
    const response = await handleRequest({ id: 5, kind: 'zip', doc: withButton('x', 'Nope') });
    expect(!response.ok && response.error).toMatchObject({
      code: 'COMPONENT_NOT_FOUND',
      nodeId: 'btn',
    });
  });

  it('zips a document with no page', async () => {
    const doc: CanvasDocument = { ...smallDocument(), pages: {}, nodes: {} };
    const entries = unzipSync(zipped(await handleRequest({ id: 6, kind: 'zip', doc })).zip);
    expect(Object.keys(entries)).toContain(`${ZIP_ROOT}/src/App.tsx`);
    expect(Object.keys(entries).some((path) => path.includes('/pages/'))).toBe(false);
  });
});

describe('handleRequest with loaded packs', () => {
  const ALPHA_REF = { version: '1.0.0', adapter: '1.0.0', sha256: 'a'.repeat(64) };
  const alphaPack: ComponentPack<null> = {
    id: 'alpha',
    version: '1.0.0',
    components: [
      {
        component: null,
        manifest: {
          name: 'AlphaCard',
          category: '알파',
          importPath: 'alpha-lib',
          props: { title: { type: 'text' } },
          style: { target: 'wrapper' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: false,
        },
      },
    ],
    providers: [{ importPath: 'alpha-lib', exportName: 'AlphaProvider' }],
    dependencies: { 'alpha-lib': '1.0.0' },
  };

  /** smallDocument pinning alpha, with an AlphaCard as the root's last child. */
  function withAlphaCard(): CanvasDocument {
    const doc = withButton('x');
    return {
      ...doc,
      packs: { alpha: ALPHA_REF },
      nodes: {
        ...doc.nodes,
        btn: {
          ...(doc.nodes['btn'] as CanvasNode),
          component: { source: 'pack', pack: 'alpha', name: 'AlphaCard' },
          props: { title: '알파' },
        },
      },
    };
  }

  it('generates a pack component with its import, Provider and linkly.packs.json', async () => {
    const response = generated(
      await handleRequest({ id: 1, kind: 'generate', doc: withAlphaCard(), packs: [alphaPack] }),
    );
    const file = (path: string) => response.files.find((item) => item.path === path)?.content;
    const view = file(Object.values(response.views)[0] as string);
    expect(view).toContain("from 'alpha-lib'");
    expect(view).toContain('AlphaCard');
    expect(file('src/App.tsx')).toContain('AlphaProvider');
    expect(JSON.parse(file('linkly.packs.json') ?? '{}')).toEqual({
      packs: { alpha: ALPHA_REF },
    });
    expect(JSON.parse(file('package.json') ?? '{}').dependencies['alpha-lib']).toBe('1.0.0');
  });

  it('fails a pack component when its pack data is not sent (the pack did not load)', async () => {
    const response = await handleRequest({ id: 2, kind: 'generate', doc: withAlphaCard() });
    expect(!response.ok && response.error).toMatchObject({
      code: 'COMPONENT_NOT_FOUND',
      nodeId: 'btn',
    });
  });

  it('fails with the registry problem for pack data that breaks the pack rules', async () => {
    const broken = { ...alphaPack, version: 'latest' };
    const response = await handleRequest({
      id: 3,
      kind: 'generate',
      doc: withAlphaCard(),
      packs: [broken],
    });
    expect(response.ok).toBe(false);
    expect(!response.ok && response.error.message).toContain('version');
    // A later request with good data is not stuck with the broken registry.
    const next = await handleRequest({
      id: 4,
      kind: 'generate',
      doc: withAlphaCard(),
      packs: [alphaPack],
    });
    expect(next.ok).toBe(true);
  });

  it('zips with the pack data too', async () => {
    const response = await handleRequest({
      id: 5,
      kind: 'zip',
      doc: withAlphaCard(),
      packs: [alphaPack],
    });
    const entries = unzipSync(zipped(response).zip);
    expect(strFromU8(entries[`${ZIP_ROOT}/linkly.packs.json`]!)).toContain('"alpha"');
  });
});
