import { randomUUID } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  discover,
  SourceCollectError,
  type DiscoverResult,
} from '../../packages/importer/src/index';
import { componentPackSchema } from '../../packages/registry/src/index';
import {
  PROJECT_PACK_ID,
  PROJECT_PACK_VERSION,
  projectPackFromDiscover,
  projectPackFromSource,
} from './project-pack';

const REPOS = fileURLToPath(new URL('../../fixtures/repos/', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const scratch = () =>
  `${REPO}.claude/tmp/project-pack-test/${process.pid}-${randomUUID().slice(0, 8)}`;
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** discover over fixtures/repos/<name>, and each discovered file's content. */
async function discovered(
  name: string,
): Promise<{ result: DiscoverResult; contents: Record<string, string> }> {
  const root = `${REPOS}${name}`;
  const result = await discover({ root });
  const contents: Record<string, string> = {};
  for (const { file } of result.components) {
    contents[file] = await readFile(`${root}/${file}`, 'utf8');
  }
  return { result, contents };
}

describe('projectPackFromDiscover', () => {
  it('m4-mixed: DataGrid with its props, its source under src/components/DataGrid.tsx', async () => {
    const { result, contents } = await discovered('m4-mixed');
    const pack = projectPackFromDiscover(result, contents);
    expect(pack.id).toBe(PROJECT_PACK_ID);
    expect(pack.version).toBe(PROJECT_PACK_VERSION);
    expect(pack.dependencies).toEqual({});
    expect(pack.components).toHaveLength(1);
    const manifest = pack.components[0]?.manifest;
    expect(manifest).toMatchObject({
      name: 'DataGrid',
      importPath: '@/components/DataGrid',
      style: { target: 'className' },
    });
    expect(Object.keys(manifest?.props ?? {}).sort()).toEqual(['columns', 'dense', 'rows']);
    expect(Object.keys(pack.source?.files ?? {})).toEqual(['src/components/DataGrid.tsx']);
    expect(pack.source?.files['src/components/DataGrid.tsx']).toContain('export function DataGrid');
    expect(componentPackSchema.safeParse(pack).success).toBe(true);
  });

  it('discover-basic: one manifest and one source per discovered component, schema-valid', async () => {
    const { result, contents } = await discovered('discover-basic');
    const pack = projectPackFromDiscover(result, contents);
    expect(pack.components.map((c) => c.manifest.name)).toEqual(
      result.components.map((c) => c.manifest.name),
    );
    expect(Object.keys(pack.source?.files ?? {}).sort()).toEqual(
      [...new Set(result.components.map((c) => c.file))].sort(),
    );
    expect(pack.components.length).toBeGreaterThan(5);
    expect(componentPackSchema.safeParse(pack).success).toBe(true);
  });

  it('throws when a discovered file has no content (error)', async () => {
    const { result } = await discovered('m4-mixed');
    expect(() => projectPackFromDiscover(result, {})).toThrow(
      'no content for the discovered file src/components/DataGrid.tsx',
    );
  });

  it('gives a schema-valid pack with no components and no files for an empty result (boundary)', () => {
    const pack = projectPackFromDiscover({ components: [], problems: [], source: 'types' }, {});
    expect(pack.components).toEqual([]);
    expect(pack.source).toEqual({ files: {} });
    expect(componentPackSchema.safeParse(pack).success).toBe(true);
  });
});

describe('projectPackFromSource', () => {
  it('vendor-acme as acme: StatusBadge, its three files under src/vendor/acme with @/types rewritten, clsx pinned', async () => {
    const dir = scratch();
    const pack = await projectPackFromSource({
      repoDir: `${REPOS}vendor-acme`,
      scratch: dir,
      name: 'acme',
      dependencies: { clsx: '2.1.1' },
    });
    expect(pack).toMatchObject({
      id: PROJECT_PACK_ID,
      version: PROJECT_PACK_VERSION,
      dependencies: { clsx: '2.1.1' },
    });
    expect(pack.components.map((c) => c.manifest)).toMatchObject([
      {
        name: 'StatusBadge',
        category: 'acme',
        importPath: '@/vendor/acme/src/components/StatusBadge',
        props: { status: { type: 'enum', options: ['ok', 'warn', 'error'] } },
      },
    ]);
    const keys = [
      'src/vendor/acme/src/components/StatusBadge.module.css',
      'src/vendor/acme/src/components/StatusBadge.tsx',
      'src/vendor/acme/src/types.ts',
    ];
    expect(Object.keys(pack.source?.files ?? {})).toEqual(keys);
    expect(pack.source?.always).toEqual(keys);
    expect(pack.source?.files['src/vendor/acme/src/components/StatusBadge.tsx']).toContain(
      "from '../types'",
    );
    expect(componentPackSchema.safeParse(pack).success).toBe(true);
    expect(await exists(dir)).toBe(false);
  });

  it('throws UNKNOWN_DEPENDENCY when dependencies leaves out an imported package, and removes the scratch folder (error)', async () => {
    const dir = scratch();
    const error = await projectPackFromSource({
      repoDir: `${REPOS}vendor-acme`,
      scratch: dir,
      name: 'acme',
      dependencies: {},
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceCollectError);
    expect(error).toMatchObject({ code: 'UNKNOWN_DEPENDENCY', package: 'clsx' });
    expect(await exists(dir)).toBe(false);
  });

  it('throws for a source with no components (boundary: discover-empty)', async () => {
    const dir = scratch();
    await expect(
      projectPackFromSource({
        repoDir: `${REPOS}discover-empty`,
        scratch: dir,
        name: 'empty',
        dependencies: {},
      }),
    ).rejects.toThrow('no component discovered');
    expect(await exists(dir)).toBe(false);
  });
});
