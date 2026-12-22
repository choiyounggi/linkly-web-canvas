import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover } from '@linkly/importer';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app';
import { DEFAULT_SOURCE_LIMITS, type SourceLimits } from './extract';
import { DiskProjectFiles } from './project-files';
import type { SourceResult } from './routes';
import { listTree, makeTestRoot, rawZip, removeTestRoot, zipOf } from './test-zips';

const failDiscover = vi.hoisted(() => ({ on: false }));
vi.mock('@linkly/importer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@linkly/importer')>();
  return {
    ...actual,
    discover: (options: Parameters<typeof actual.discover>[0]) =>
      failDiscover.on ? Promise.reject(new Error('boom')) : actual.discover(options),
  };
});

const MIB = 1024 * 1024;
const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/repos/discover-basic',
);
const FIXTURE_COMPONENTS = path.join(FIXTURE, 'src', 'components');

/** Every file of the fixture's src/components, under one top folder like a GitHub download. */
async function fixtureZip(top = 'discover-basic-main'): Promise<Buffer> {
  const names = await readdir(FIXTURE_COMPONENTS, { recursive: true, withFileTypes: true });
  const files: Record<string, Buffer> = {};
  for (const entry of names.filter((e) => e.isFile())) {
    const full = path.join(entry.parentPath, entry.name);
    const relative = path.relative(FIXTURE_COMPONENTS, full).split(path.sep).join('/');
    files[`${top}/${relative}`] = await readFile(full);
  }
  return zipOf(files);
}

describe('source routes', () => {
  let storage: string;
  let projectFiles: DiskProjectFiles;
  let app: FastifyInstance;
  let projectId: string;

  const start = async (limits?: SourceLimits) => {
    await app?.close();
    app = buildApp({ projectFiles, ...(limits === undefined ? {} : { sourceLimits: limits }) });
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Site' } });
    projectId = res.json<{ id: string }>().id;
  };

  beforeEach(async () => {
    failDiscover.on = false;
    storage = await makeTestRoot();
    projectFiles = new DiskProjectFiles(storage);
    await start();
  });

  afterEach(async () => {
    await app.close();
    await removeTestRoot(storage);
  });

  const upload = (bytes: Buffer, name = 'ui-kit', id = projectId) =>
    app.inject({
      method: 'POST',
      url: `/projects/${id}/sources/${name}`,
      headers: { 'content-type': 'application/zip' },
      payload: bytes,
    });

  const vendorTree = (name = 'ui-kit') =>
    listTree(path.join(projectFiles.root(projectId), 'src', 'vendor', name));
  const tempTree = () => listTree(path.join(storage, '.tmp', projectId));

  /** Nothing of a refused upload is left: no vendor folder, no work folder content. */
  const expectNothingWritten = async () => {
    expect(await listTree(path.join(projectFiles.root(projectId), 'src', 'vendor'))).toEqual([]);
    expect(await tempTree()).toEqual([]);
  };

  describe('POST /projects/:id/sources/:name', () => {
    it('extracts the fixture components, strips the top folder and discovers them', async () => {
      const res = await upload(await fixtureZip());
      expect(res.statusCode).toBe(200);
      const body = res.json<SourceResult>();

      const direct = await discover({ root: FIXTURE, category: 'ui-kit' });
      expect(body.components.map((c) => c.manifest.name)).toEqual(
        direct.components.map((c) => c.manifest.name),
      );
      // 11 component files: helpers.tsx exports none, Broken.tsx does not parse, the rest one each.
      expect(body.components).toHaveLength(10);
      const aliasUsers: string[] = [];
      for (const component of body.components) {
        const original = direct.components.find((c) => c.manifest.name === component.manifest.name);
        const relative = original?.file.replace(/^src\/components\//, '');
        expect(component.file).toBe(`src/vendor/ui-kit/${relative}`);
        expect(component.manifest.importPath).toBe(
          `@/vendor/ui-kit/${relative?.replace(/\.tsx$/, '')}`,
        );
        const expected = { ...original?.manifest, importPath: component.manifest.importPath };
        const text = await readFile(path.join(FIXTURE_COMPONENTS, relative ?? ''), 'utf8');
        if (text.includes("from '@/types'")) {
          // The project has no tsconfig mapping `@/*`, so types from the fixture's
          // src/types.ts are unknown here: each prop is kept with fewer details, or hidden.
          aliasUsers.push(component.manifest.name);
          const seen = [
            ...Object.keys(component.manifest.props),
            ...component.hidden.map((h) => h.prop),
          ];
          expect(seen.sort()).toEqual(Object.keys(expected.props ?? {}).sort());
          expect({ ...component.manifest, props: {} }).toEqual({ ...expected, props: {} });
        } else {
          expect(component.manifest).toEqual(expected);
        }
      }
      expect(aliasUsers).toEqual(['ButtonWithEvent', 'ListWithRows', 'SizeEnum']);
      expect(body.name).toBe('ui-kit');
      // The fixture's 14 files: 11 components, then broken/ with Broken.tsx and 2 configs.
      expect(body.files).toBe(14);
      expect(await vendorTree()).toContain('broken/Broken.tsx');
      expect(await vendorTree()).not.toContain('discover-basic-main');
      expect(body.dependencies).toEqual({});
      expect(await tempTree()).toEqual([]);
    });

    it('returns the package.json dependencies exactly as written', async () => {
      const deps = { react: '^19.0.0', clsx: '~2.1.1', local: 'file:../x' };
      const res = await upload(
        await zipOf({
          'kit/package.json': JSON.stringify({ name: 'kit', dependencies: deps }),
          'kit/Button.tsx':
            'export const Button = ({ label }: { label: string }) => <b>{label}</b>;',
        }),
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ files: 2, dependencies: deps, problems: [] });
      expect(res.json<SourceResult>().components.map((c) => c.manifest.importPath)).toEqual([
        '@/vendor/ui-kit/Button',
      ]);
    });

    it.each([
      ['not JSON', '{ nope'],
      ['dependencies not an object of strings', JSON.stringify({ dependencies: { a: 1 } })],
      ['not an object', '[]'],
    ])('reports a broken package.json (%s) and returns {}', async (_label, text) => {
      const res = await upload(await zipOf({ 'package.json': text }));
      expect(res.statusCode).toBe(200);
      const body = res.json<SourceResult>();
      expect(body.dependencies).toEqual({});
      expect(body.problems).toHaveLength(1);
      expect(body.problems[0]?.file).toBe('src/vendor/ui-kit/package.json');
    });

    it('puts a discovery crash into problems and keeps the files', async () => {
      failDiscover.on = true;
      const res = await upload(await zipOf({ 'a.tsx': 'export const A = () => null;' }));
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        files: 1,
        components: [],
        problems: [{ file: '.', message: '탐지하지 못했습니다: boom' }],
      });
      expect(await vendorTree()).toEqual(['a.tsx']);
    });

    it.each([
      ['zip slip', '../evil.tsx'],
      ['absolute path', '/evil.tsx'],
      ['backslash', 'kit\\evil.tsx'],
    ])('refuses a %s entry with 400 and leaves nothing on disk', async (_label, name) => {
      const res = await upload(
        rawZip([
          { name: 'kit/ok.tsx', data: 'x' },
          { name, data: 'x' },
        ]),
      );
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'UNSAFE_ZIP_ENTRY', entry: name });
      await expectNothingWritten();
    });

    it('refuses a symbolic link with 400 and leaves nothing on disk', async () => {
      const res = await upload(
        rawZip([
          { name: 'kit/ok.tsx', data: 'x' },
          { name: 'kit/passwd', data: '/etc/passwd', mode: 0o120777 },
        ]),
      );
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'UNSAFE_ZIP_ENTRY', entry: 'kit/passwd' });
      await expectNothingWritten();
    });

    it.each([
      ['differ only in case', ['A.tsx', 'a.tsx']],
      ['make a file and a folder of one name, by case', ['Readme', 'readme/x']],
      ['differ only in NFC/NFD form', ['\u00e9.tsx', 'e\u0301.tsx']],
    ])('refuses two names that %s with 400 INVALID_ZIP before writing', async (_label, names) => {
      const res = await upload(rawZip(names.map((name) => ({ name, data: 'x' }))));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'INVALID_ZIP', entry: names[1] });
      await expectNothingWritten();
    });

    it.each([
      ['total', { totalBytes: 15 }, { a: 'x'.repeat(10), b: 'x'.repeat(10) }],
      ['entries', { entries: 2 }, { a: '1', b: '2', c: '3' }],
      ['file', { fileBytes: 5 }, { a: '1', b: 'x'.repeat(6) }],
    ])(
      'refuses a zip over the %s limit with 413 and leaves nothing',
      async (limit, over, files) => {
        await start({ ...DEFAULT_SOURCE_LIMITS, ...over });
        const res = await upload(await zipOf(files));
        expect(res.statusCode).toBe(413);
        expect(res.json()).toEqual({ error: 'SOURCE_TOO_LARGE', limit });
        await expectNothingWritten();
      },
    );

    it('refuses a body over the compressed limit with 413 before reading it', async () => {
      const bytes = await zipOf({ a: 'x' });
      await start({ ...DEFAULT_SOURCE_LIMITS, compressedBytes: bytes.length - 1 });
      const res = await upload(bytes);
      expect(res.statusCode).toBe(413);
      expect(res.json()).toEqual({ error: 'SOURCE_TOO_LARGE', limit: 'compressed' });
      await expectNothingWritten();
    });

    it('takes bodies up to 20 MiB, above the app-wide 2 MiB limit, and refuses one byte more', async () => {
      expect(DEFAULT_SOURCE_LIMITS.compressedBytes).toBe(20 * MIB);
      const big = await zipOf({ 'noise.bin': randomBytes(3 * MIB) });
      expect(big.length).toBeGreaterThan(3 * MIB);
      expect((await upload(big)).statusCode).toBe(200);
      const over = await upload(Buffer.alloc(20 * MIB + 1));
      expect(over.statusCode).toBe(413);
      expect(over.json()).toEqual({ error: 'SOURCE_TOO_LARGE', limit: 'compressed' });
    });

    it.each([
      ['garbage', Buffer.from('this is not a zip')],
      ['an empty body', Buffer.alloc(0)],
    ])('refuses %s with 400 INVALID_ZIP', async (_label, bytes) => {
      const res = await upload(bytes);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'INVALID_ZIP' });
      await expectNothingWritten();
    });

    it('answers 404 PROJECT_NOT_FOUND for an unknown or malformed project id', async () => {
      const bytes = await zipOf({ a: 'x' });
      for (const id of [randomUUID(), 'not-a-uuid', `${randomUUID()}x`]) {
        const res = await upload(bytes, 'ui-kit', id);
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
      }
      expect(await listTree(storage)).toEqual([]);
    });

    it.each(['UI', '-kit', 'a_b', 'a.b', 'a'.repeat(65), 'kit%2Fx', '%2E%2E%2Fx'])(
      'refuses the source name %j with 400 INVALID_SOURCE_NAME',
      async (name) => {
        const res = await upload(await zipOf({ a: 'x' }), name);
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: 'INVALID_SOURCE_NAME' });
        await expectNothingWritten();
      },
    );

    it('accepts names of 1 and 64 characters', async () => {
      expect((await upload(await zipOf({ a: 'x' }), '0')).statusCode).toBe(200);
      expect((await upload(await zipOf({ a: 'x' }), `a${'-'.repeat(63)}`)).statusCode).toBe(200);
    });

    it('refuses another content type with 415', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/projects/${projectId}/sources/ui-kit`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: await zipOf({ a: 'x' }),
      });
      expect(res.statusCode).toBe(415);
      // The scope's error handler hands everything but the body limit to the app's.
      expect(res.json()).toEqual({ error: 'UNSUPPORTED_MEDIA_TYPE' });
    });

    it('accepts an empty zip: 200 with no files and no components', async () => {
      const res = await upload(await zipOf({}));
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        name: 'ui-kit',
        files: 0,
        components: [],
        problems: [],
        dependencies: {},
        warnings: [],
      });
      expect(await vendorTree()).toEqual([]);
    });

    it.each(['dependencies', 'devDependencies'])(
      'warns about a Tailwind major other than the shadcn pack’s in %s, also on a later discover',
      async (field) => {
        const json = JSON.stringify({ [field]: { tailwindcss: '^3.4.0' } });
        const warnings = [
          '이 소스는 Tailwind 3을 씁니다. shadcn 팩은 Tailwind 4로 따로 컴파일합니다',
        ];
        const res = await upload(await zipOf({ 'package.json': json }));
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ problems: [], warnings });
        const again = await app.inject(`/projects/${projectId}/sources/ui-kit/discover`);
        expect(again.json()).toMatchObject({ warnings });
      },
    );

    it('reads devDependencies when the range in dependencies names no major', async () => {
      const json = JSON.stringify({
        dependencies: { tailwindcss: 'latest' },
        devDependencies: { tailwindcss: '^3.4.0' },
      });
      const res = await upload(await zipOf({ 'package.json': json }));
      expect(res.json<SourceResult>().warnings).toEqual([
        '이 소스는 Tailwind 3을 씁니다. shadcn 팩은 Tailwind 4로 따로 컴파일합니다',
      ]);
    });

    it.each([
      [
        'the same major in dependencies, whatever devDependencies says',
        {
          dependencies: { tailwindcss: '^4.1.0' },
          devDependencies: { tailwindcss: '^3.4.0' },
        },
      ],
      ['the same major', { devDependencies: { tailwindcss: '^4.1.0' } }],
      ['no Tailwind', { dependencies: { clsx: '^2.1.0' } }],
      ['a range that names no major', { dependencies: { tailwindcss: 'latest' } }],
      ['a version that is not text (error)', { devDependencies: { tailwindcss: 3 } }],
      ['devDependencies that is no object (error)', { devDependencies: null }],
    ])('has no warning for %s', async (_label, packageJson) => {
      const res = await upload(await zipOf({ 'package.json': JSON.stringify(packageJson) }));
      expect(res.statusCode).toBe(200);
      expect(res.json<SourceResult>().warnings).toEqual([]);
    });

    it('replaces the folder on a second upload: old files are gone', async () => {
      await upload(await zipOf({ 'Old.tsx': 'export const Old = () => null;' }));
      const res = await upload(await zipOf({ 'New.tsx': 'export const New = () => null;' }));
      expect(res.statusCode).toBe(200);
      expect(res.json<SourceResult>().components.map((c) => c.manifest.name)).toEqual(['New']);
      expect(await vendorTree()).toEqual(['New.tsx']);
      expect(await tempTree()).toEqual([]);
    });

    it('keeps the old folder when the new zip fails halfway through extraction', async () => {
      await start({ ...DEFAULT_SOURCE_LIMITS, totalBytes: 15 });
      await upload(await zipOf({ 'Old.tsx': 'export const Old = () => null;'.slice(0, 15) }));
      const before = await vendorTree();
      expect(before).toEqual(['Old.tsx']);
      // The first file is written before the second passes the total limit.
      const res = await upload(
        await zipOf({ 'New.tsx': 'x'.repeat(10), 'Big.tsx': 'x'.repeat(10) }),
      );
      expect(res.statusCode).toBe(413);
      expect(await vendorTree()).toEqual(before);
      expect(
        await readFile(
          path.join(projectFiles.root(projectId), 'src/vendor/ui-kit/Old.tsx'),
          'utf8',
        ),
      ).toBe('export const Ol');
      expect(await tempTree()).toEqual([]);
    });

    it('runs uploads of the same name one after another, never mixing them', async () => {
      const a = await zipOf(Object.fromEntries([...Array(20)].map((_, i) => [`A${i}.ts`, 'a'])));
      const b = await zipOf(Object.fromEntries([...Array(20)].map((_, i) => [`B${i}.ts`, 'b'])));
      const results = await Promise.all([upload(a), upload(b), upload(a)]);
      expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
      const tree = await vendorTree();
      expect(tree).toHaveLength(20);
      expect(tree.every((name) => name.startsWith('A'))).toBe(true);
      expect(await tempTree()).toEqual([]);
    });
  });

  describe('GET /projects/:id/sources and /sources/:name/discover', () => {
    it('lists uploaded sources, sorted', async () => {
      expect((await app.inject(`/projects/${projectId}/sources`)).json()).toEqual({ sources: [] });
      await upload(await zipOf({ a: 'x' }), 'zeta');
      await upload(await zipOf({ a: 'x' }), 'alpha');
      const res = await app.inject(`/projects/${projectId}/sources`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ sources: ['alpha', 'zeta'] });
    });

    it('lists only folders whose names are valid source names', async () => {
      const vendor = path.join(projectFiles.root(projectId), 'src', 'vendor');
      await mkdir(path.join(vendor, 'Bad.Name'), { recursive: true });
      await mkdir(path.join(vendor, 'good'));
      const res = await app.inject(`/projects/${projectId}/sources`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ sources: ['good'] });
    });

    it('discovers a stored source again with the upload response shape', async () => {
      const uploaded = (await upload(await fixtureZip())).json<SourceResult>();
      const res = await app.inject(`/projects/${projectId}/sources/ui-kit/discover`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(uploaded);
    });

    it('answers 404 for an unknown project or source, 400 for a bad name', async () => {
      const unknownProject = await app.inject(`/projects/${randomUUID()}/sources`);
      expect(unknownProject.statusCode).toBe(404);
      expect(unknownProject.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
      const missing = await app.inject(`/projects/${projectId}/sources/nope/discover`);
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: 'SOURCE_NOT_FOUND' });
      const bad = await app.inject(`/projects/${projectId}/sources/Bad_Name/discover`);
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: 'INVALID_SOURCE_NAME' });
    });
  });
});
