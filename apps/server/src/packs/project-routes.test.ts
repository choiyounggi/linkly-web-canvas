import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { InMemoryProjectRepository } from '../projects/memory-repository';
import { DiskProjectFiles } from '../sources/project-files';
import { makeTestRoot, removeTestRoot, zipOf } from '../sources/test-zips';
import { PACK_SOURCE_LIMITS, PROJECT_PACK_BODY_LIMIT } from './project-routes';
import { FakeQueue } from './test-queue';

const ACME = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../fixtures/repos/vendor-acme',
);
const BADGE = 'src/vendor/acme/src/components/StatusBadge.tsx';

/** Every file of fixtures/repos/vendor-acme under one top folder, like a GitHub download. */
async function acmeZip(): Promise<Buffer> {
  const entries = await readdir(ACME, { recursive: true, withFileTypes: true });
  const files: Record<string, Buffer> = {};
  for (const entry of entries.filter((e) => e.isFile())) {
    const full = path.join(entry.parentPath, entry.name);
    files[`acme-main/${path.relative(ACME, full).split(path.sep).join('/')}`] =
      await readFile(full);
  }
  return zipOf(files);
}

/** A zip of `files` (source-relative path → text) under one top folder. */
const sourceZip = (files: Record<string, string>) =>
  zipOf(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [`repo-main/${name}`, text])),
  );

const COMPONENT_A = (imports: string) =>
  `${imports}\nexport function A({ label }: { label: string }) {\n  return <span>{label}</span>;\n}\n`;

const badge = (overrides: Record<string, unknown> = {}) => ({
  source: 'acme',
  file: BADGE,
  name: 'StatusBadge',
  label: '상태 배지',
  category: 'acme',
  defaultSize: { width: 'hug', height: 'hug' },
  hiddenProps: [],
  ...overrides,
});

describe('POST /projects/:id/pack/builds', () => {
  let storage: string;
  let app: FastifyInstance;
  let queue: FakeQueue;
  let projectId: string;

  beforeEach(async () => {
    storage = await makeTestRoot();
    queue = new FakeQueue();
    app = buildApp({ projectFiles: new DiskProjectFiles(storage), packQueue: queue });
    const res = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Site' } });
    projectId = res.json<{ id: string }>().id;
  });

  afterEach(async () => {
    await app.close();
    await removeTestRoot(storage);
  });

  const upload = async (name: string, bytes: Buffer) => {
    const res = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/sources/${name}`,
      headers: { 'content-type': 'application/zip' },
      payload: bytes,
    });
    expect(res.statusCode).toBe(200);
  };
  const build = (payload: unknown, id = projectId) =>
    app.inject({
      method: 'POST',
      url: `/projects/${id}/pack/builds`,
      headers: { 'content-type': 'application/json' },
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  it('202: queues a project draft with the overrides, the gathered files and @/types rewritten', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge({ hiddenProps: ['label'] })] });
    expect(res.statusCode).toBe(202);
    const { jobId, state } = res.json<{ jobId: string; state: string }>();
    expect(state).toBe('queued');
    expect(jobId).toMatch(new RegExp(`^project-${projectId}-[0-9a-f]{16}$`));
    expect(queue.enqueued).toHaveLength(1);
    const job = queue.enqueued[0]!.job;
    if (job.kind !== 'project') throw new Error('expected a project job');
    expect(Object.keys(job.draft.files)).toEqual([
      'src/vendor/acme/src/components/StatusBadge.module.css',
      BADGE,
      'src/vendor/acme/src/types.ts',
    ]);
    expect(job.draft.files[BADGE]).toContain("from '../types'");
    expect(job.draft.ranges).toEqual({ clsx: '^2.1.0' });
    const manifest = job.draft.components[0]!.manifest;
    expect(manifest).toMatchObject({
      name: 'StatusBadge',
      label: '상태 배지',
      category: 'acme',
      importPath: '@/vendor/acme/src/components/StatusBadge',
      defaultSize: { width: 'hug', height: 'hug' },
    });
    // Discovered with the source's own tsconfig: Status is an enum, and `label` was hidden.
    expect(manifest.props['status']).toEqual({
      type: 'enum',
      options: ['ok', 'warn', 'error'],
      default: 'ok',
    });
    expect(Object.hasOwn(manifest.props, 'label')).toBe(false);
  });

  it('the same request twice → the same job id; an empty label is left out', async () => {
    await upload('acme', await acmeZip());
    const first = await build({ components: [badge({ label: '' })] });
    const second = await build({ components: [badge({ label: '' })] });
    expect(first.statusCode).toBe(202);
    expect(second.json()).toEqual(first.json());
    expect(queue.enqueued.map((e) => e.jobId)).toEqual([
      first.json<{ jobId: string }>().jobId,
      first.json<{ jobId: string }>().jobId,
    ]);
    const job = queue.enqueued[0]!.job;
    if (job.kind !== 'project') throw new Error('expected a project job');
    expect(Object.hasOwn(job.draft.components[0]!.manifest, 'label')).toBe(false);
  });

  it.each([
    ['no components field', {}],
    ['0 components', { components: [] }],
    ['201 components', { components: Array.from({ length: 201 }, () => badge()) }],
    ['a defaultSize of the wrong shape', { components: [badge({ defaultSize: { width: 3 } })] }],
    ['an unknown field', { components: [badge({ extra: true })] }],
    ['a body that is not JSON', '{"components": ['],
  ])('400 INVALID_REQUEST for %s', async (_label, payload) => {
    const res = await build(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_REQUEST', message: expect.any(String) });
    expect(queue.enqueued).toEqual([]);
  });

  it('400 INVALID_REQUEST when the overridden manifest breaks the schema (blank category)', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge({ category: '   ' })] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'INVALID_REQUEST',
      message: expect.stringContaining('category'),
    });
  });

  it('404 PROJECT_NOT_FOUND for an unknown or malformed id', async () => {
    expect((await build({ components: [badge()] }, randomUUID())).json()).toEqual({
      error: 'PROJECT_NOT_FOUND',
    });
    const res = await build({ components: [badge()] }, 'not-a-uuid');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'PROJECT_NOT_FOUND' });
  });

  it('404 SOURCE_NOT_FOUND names the missing source', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge(), badge({ source: 'nope', name: 'X' })] });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'SOURCE_NOT_FOUND', source: 'nope' });
  });

  it('400 COMPONENT_NOT_FOUND when discovery has no such component (the request is not trusted)', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge({ name: 'Invented' })] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'COMPONENT_NOT_FOUND',
      source: 'acme',
      file: BADGE,
      name: 'Invented',
    });
    const elsewhere = await build({
      components: [badge({ file: 'src/vendor/acme/src/types.ts' })],
    });
    expect(elsewhere.json()).toMatchObject({ error: 'COMPONENT_NOT_FOUND' });
  });

  it('400 DUPLICATE_COMPONENT_NAME when two picked components share a name', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge(), badge({ label: '다른 이름' })] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'DUPLICATE_COMPONENT_NAME', name: 'StatusBadge' });
  });

  it('400 INVALID_HIDDEN_PROP for a prop the manifest does not have', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge({ hiddenProps: ['nope'] })] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'INVALID_HIDDEN_PROP', name: 'StatusBadge', prop: 'nope' });
  });

  it('a hidden prop listed twice is hidden once (boundary) → 202 without that prop', async () => {
    await upload('acme', await acmeZip());
    const res = await build({ components: [badge({ hiddenProps: ['label', 'label'] })] });
    expect(res.statusCode).toBe(202);
    const job = queue.enqueued[0]!.job;
    if (job.kind !== 'project') throw new Error('expected a project job');
    const { props } = job.draft.components[0]!.manifest;
    expect(Object.hasOwn(props, 'label')).toBe(false);
    expect(Object.hasOwn(props, 'status')).toBe(true);
  });

  it('400 INVALID_REQUEST when two sources need one package at different ranges, naming both', async () => {
    const withClsx = (range: string, name: string) =>
      sourceZip({
        'package.json': JSON.stringify({ dependencies: { clsx: range } }),
        [`src/${name}.tsx`]: `import clsx from 'clsx';\nexport function ${name}({ label }: { label: string }) {\n  return <span className={clsx('x')}>{label}</span>;\n}\n`,
      });
    await upload('a', await withClsx('^1.0.0', 'A'));
    await upload('b', await withClsx('^2.0.0', 'B'));
    const res = await build({
      components: [
        badge({ source: 'a', file: 'src/vendor/a/src/A.tsx', name: 'A' }),
        badge({ source: 'b', file: 'src/vendor/b/src/B.tsx', name: 'B' }),
      ],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'INVALID_REQUEST',
      message: 'sources a and b need clsx at different ranges: ^1.0.0 and ^2.0.0',
    });
    expect(queue.enqueued).toEqual([]);
  });

  it('400 UNSUPPORTED_SOURCE_FILE unsupported-specifier for react-dom/server (not a shared module)', async () => {
    await upload(
      'ssr',
      await sourceZip({ 'src/A.tsx': COMPONENT_A("import 'react-dom/server';") }),
    );
    const res = await build({
      components: [badge({ source: 'ssr', file: 'src/vendor/ssr/src/A.tsx', name: 'A' })],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'UNSUPPORTED_SOURCE_FILE',
      file: 'src/vendor/ssr/src/A.tsx',
      specifier: 'react-dom/server',
      reason: 'unsupported-specifier',
    });
  });

  it('400 UNSUPPORTED_SOURCE_FILE for an imported .svg', async () => {
    await upload(
      'bad',
      await sourceZip({
        'src/A.tsx': COMPONENT_A("import './logo.svg';"),
        'src/logo.svg': '<svg/>',
      }),
    );
    const res = await build({
      components: [badge({ source: 'bad', file: 'src/vendor/bad/src/A.tsx', name: 'A' })],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'UNSUPPORTED_SOURCE_FILE',
      file: 'src/vendor/bad/src/A.tsx',
      specifier: './logo.svg',
      reason: 'file-type',
    });
  });

  it('400 UNKNOWN_DEPENDENCY for a package the source package.json does not list', async () => {
    await upload('bad', await sourceZip({ 'src/A.tsx': COMPONENT_A("import 'lodash';") }));
    const res = await build({
      components: [badge({ source: 'bad', file: 'src/vendor/bad/src/A.tsx', name: 'A' })],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'UNKNOWN_DEPENDENCY',
      file: 'src/vendor/bad/src/A.tsx',
      package: 'lodash',
    });
  });

  it('413 PACK_SOURCE_TOO_LARGE limit files: one file over 500', async () => {
    const count = PACK_SOURCE_LIMITS.files; // A.tsx + 500 imported files = 501
    const files: Record<string, string> = {};
    const imports: string[] = [];
    for (let i = 0; i < count; i++) {
      files[`src/f${i}.ts`] = `export const f${i} = ${i};\n`;
      imports.push(`import './f${i}';`);
    }
    files['src/A.tsx'] = COMPONENT_A(imports.join('\n'));
    await upload('many', await sourceZip(files));
    const res = await build({
      components: [badge({ source: 'many', file: 'src/vendor/many/src/A.tsx', name: 'A' })],
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'PACK_SOURCE_TOO_LARGE', limit: 'files' });
  });

  it('413 PACK_SOURCE_TOO_LARGE limit bytes: just over 2 MiB in all', async () => {
    const big = `// ${'x'.repeat(PACK_SOURCE_LIMITS.bytes / 2)}\nexport const b = 1;\n`;
    await upload(
      'big',
      await sourceZip({
        'src/A.tsx': COMPONENT_A("import './b1';\nimport './b2';"),
        'src/b1.ts': big,
        'src/b2.ts': big,
      }),
    );
    const res = await build({
      components: [badge({ source: 'big', file: 'src/vendor/big/src/A.tsx', name: 'A' })],
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'PACK_SOURCE_TOO_LARGE', limit: 'bytes' });
  });

  it('413 for a body over 256 KiB (boundary)', async () => {
    const res = await build({
      components: [badge({ label: 'x'.repeat(PROJECT_PACK_BODY_LIMIT) })],
    });
    expect(res.statusCode).toBe(413);
    expect(queue.enqueued).toEqual([]);
  });

  it('503 PACK_BUILDS_DISABLED without a queue (no REDIS_URL)', async () => {
    await app.close();
    app = buildApp({ projectFiles: new DiskProjectFiles(storage) });
    const res = await build({ components: [badge()] });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'PACK_BUILDS_DISABLED' });
  });
});

/** Disk project files that can hold `replaceDir` until released, and record replace and list calls. */
class GatedProjectFiles extends DiskProjectFiles {
  readonly events: string[] = [];
  gate: Promise<void> | undefined;
  onHeld: (() => void) | undefined;

  override async replaceDir(projectId: string, relDir: string, fromDir: string): Promise<void> {
    if (this.gate !== undefined) {
      this.events.push('upload:held');
      this.onHeld?.();
      await this.gate;
    }
    await super.replaceDir(projectId, relDir, fromDir);
    this.events.push('upload:replaced');
  }

  override async list(projectId: string, relDir: string): Promise<string[]> {
    this.events.push('build:list');
    return super.list(projectId, relDir);
  }
}

/** Finds projects whatever the letter case of the id, as Postgres's uuid column does. */
class CaseInsensitiveRepository extends InMemoryProjectRepository {
  override getProject(id: string) {
    return super.getProject(id.toLowerCase());
  }
}

describe('POST /projects/:id/pack/builds — one project, one lock with uploads', () => {
  it('a build sent (with an upper-case id) during an upload waits for it and reads the new source', async () => {
    const storage = await makeTestRoot();
    const files = new GatedProjectFiles(storage);
    const queue = new FakeQueue();
    const app = buildApp({
      projectFiles: files,
      repository: new CaseInsensitiveRepository(),
      packQueue: queue,
    });
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/projects',
        payload: { name: 'P' },
      });
      const id = created.json<{ id: string }>().id;
      const upload = async (zip: Buffer) =>
        app.inject({
          method: 'POST',
          url: `/projects/${id}/sources/acme`,
          headers: { 'content-type': 'application/zip' },
          payload: zip,
        });
      const component = (name: string) =>
        `export function ${name}({ label }: { label: string }) {\n  return <span>{label}</span>;\n}\n`;
      // v1 has A only; v2 adds B.
      expect((await upload(await sourceZip({ 'src/A.tsx': component('A') }))).statusCode).toBe(200);
      files.events.length = 0;

      let release!: () => void;
      files.gate = new Promise<void>((resolve) => (release = resolve));
      const held = new Promise<void>((resolve) => (files.onHeld = resolve));
      const uploading = upload(
        await sourceZip({ 'src/A.tsx': component('A'), 'src/B.tsx': component('B') }),
      );
      await held;
      const building = app.inject({
        method: 'POST',
        url: `/projects/${id.toUpperCase()}/pack/builds`,
        payload: {
          components: [badge({ source: 'acme', file: 'src/vendor/acme/src/B.tsx', name: 'B' })],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      // The build has not started discovering while the upload is held.
      expect(files.events).toEqual(['upload:held']);
      release();

      expect((await uploading).statusCode).toBe(200);
      const built = await building;
      expect(files.events).toEqual(['upload:held', 'upload:replaced', 'build:list']);
      expect(built.statusCode).toBe(202);
      const job = queue.enqueued[0]!.job;
      if (job.kind !== 'project') throw new Error('expected a project job');
      expect(Object.keys(job.draft.files)).toEqual(['src/vendor/acme/src/B.tsx']);
    } finally {
      files.gate = undefined;
      await app.close();
      await removeTestRoot(storage);
    }
  });
});
