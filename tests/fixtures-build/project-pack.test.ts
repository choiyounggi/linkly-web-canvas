import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discover, type DiscoverResult } from '../../packages/importer/src/index';
import { componentPackSchema } from '../../packages/registry/src/index';
import { PROJECT_PACK_ID, PROJECT_PACK_VERSION, projectPackFromDiscover } from './project-pack';

const REPOS = fileURLToPath(new URL('../../fixtures/repos/', import.meta.url));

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
