import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { componentManifestSchema } from '@linkly/registry';
import { afterEach, describe, expect, it } from 'vitest';
import { discover, type DiscoverResult } from './discover';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const fixture = (name: string): string => path.join(repoRoot, 'fixtures/repos', name);
// Scratch repos live in the git-ignored .claude/tmp at the repo root, not under
// packages/ (other tests walk that tree), one folder per test process.
const TMP = path.join(
  repoRoot,
  '.claude/tmp/importer-test',
  `${process.pid}-${randomUUID().slice(0, 8)}`,
);
/** Folders a test made unreadable; made readable again before cleanup. */
const locked: string[] = [];

afterEach(async () => {
  for (const dir of locked.splice(0)) await chmod(dir, 0o755);
  await rm(TMP, { recursive: true, force: true });
});

/** Writes `files` (root-relative path → text) into a fresh scratch repo and returns its root. */
async function scratchRepo(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(TMP, name);
  await mkdir(root, { recursive: true });
  for (const [relative, text] of Object.entries(files)) {
    const full = path.join(root, relative);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, text);
  }
  return root;
}

const component = (name: string): string =>
  `export function ${name}({ label }: { label: string }) {\n  return <span>{label}</span>;\n}\n`;

const names = (result: DiscoverResult): string[] => result.components.map((c) => c.manifest.name);

describe('discover — discover-basic (the eight prop shapes)', () => {
  it('drafts the expected manifest for every component, sorted by file', async () => {
    const result = await discover({ root: fixture('discover-basic') });
    expect(result).toEqual({
      source: 'types',
      components: [
        {
          file: 'src/components/Avatar.tsx',
          manifest: {
            name: 'Avatar',
            category: '프로젝트',
            importPath: '@/components/Avatar',
            props: { src: { type: 'text', default: 'src' }, alt: { type: 'text', default: '' } },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/ButtonWithEvent.tsx',
          manifest: {
            name: 'ButtonWithEvent',
            category: '프로젝트',
            importPath: '@/components/ButtonWithEvent',
            exportName: 'ButtonWithEvent',
            props: {
              label: { type: 'text', default: 'label' },
              onClick: { type: 'event', signature: '() => void' },
              onSave: { type: 'event', signature: '(row: unknown, index: number) => void' },
            },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/CardWithChildren.tsx',
          manifest: {
            name: 'CardWithChildren',
            category: '프로젝트',
            importPath: '@/components/CardWithChildren',
            exportName: 'CardWithChildren',
            props: { title: { type: 'text', default: 'title' }, footer: { type: 'slot' } },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: true,
          },
          hidden: [],
        },
        {
          file: 'src/components/FancyInput.tsx',
          manifest: {
            name: 'FancyInput',
            category: '프로젝트',
            importPath: '@/components/FancyInput',
            exportName: 'FancyInput',
            props: {
              placeholder: { type: 'text', default: '입력' },
              disabled: { type: 'boolean', default: false },
            },
            style: { target: 'className' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/GenericList.tsx',
          manifest: {
            name: 'GenericList',
            category: '프로젝트',
            importPath: '@/components/GenericList',
            exportName: 'GenericList',
            props: { title: { type: 'text', default: 'title' } },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [
            { prop: 'items', reason: '제네릭 타입은 지원하지 않습니다' },
            { prop: 'renderItem', reason: '제네릭 타입은 지원하지 않습니다' },
          ],
        },
        {
          file: 'src/components/ListWithRows.tsx',
          manifest: {
            name: 'ListWithRows',
            category: '프로젝트',
            importPath: '@/components/ListWithRows',
            exportName: 'ListWithRows',
            props: {
              rows: {
                type: 'data',
                shape: 'array',
                fields: { id: 'string', name: 'string', age: 'number', active: 'boolean' },
              },
              tags: { type: 'data', shape: 'array' },
              summary: {
                type: 'data',
                shape: 'object',
                fields: { title: 'string', count: 'number' },
              },
            },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/NumberMax.tsx',
          manifest: {
            name: 'NumberMax',
            category: '프로젝트',
            importPath: '@/components/NumberMax',
            exportName: 'NumberMax',
            props: {
              max: { type: 'number', default: 10 },
              offset: { type: 'number', default: -2 },
            },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/SizeEnum.tsx',
          manifest: {
            name: 'SizeEnum',
            category: '프로젝트',
            importPath: '@/components/SizeEnum',
            exportName: 'SizeEnum',
            props: {
              size: { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md' },
              tone: { type: 'enum', options: ['neutral', 'danger'], default: 'neutral' },
            },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/StringLabel.tsx',
          manifest: {
            name: 'StringLabel',
            category: '프로젝트',
            importPath: '@/components/StringLabel',
            exportName: 'StringLabel',
            props: { text: { type: 'text', default: '라벨' } },
            style: { target: 'className' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
        {
          file: 'src/components/ToggleFlag.tsx',
          manifest: {
            name: 'ToggleFlag',
            category: '프로젝트',
            importPath: '@/components/ToggleFlag',
            exportName: 'ToggleFlag',
            props: { on: { type: 'boolean', default: false }, label: { type: 'text' } },
            style: { target: 'wrapper' },
            defaultSize: { width: 'hug', height: 'hug' },
            canHaveChildren: false,
          },
          hidden: [],
        },
      ],
      problems: [{ file: 'src/components/broken/Broken.tsx', message: "6번째 줄: '}' expected." }],
    });
  });

  it('reports the file with a syntax error once, with its line, and still discovers the rest', async () => {
    const result = await discover({ root: fixture('discover-basic') });
    const broken = result.problems.filter((p) => p.file === 'src/components/broken/Broken.tsx');
    expect(broken).toEqual([
      { file: 'src/components/broken/Broken.tsx', message: "6번째 줄: '}' expected." },
    ]);
    expect(result.components).toHaveLength(10);
    expect(names(result)).not.toContain('Broken');
  });

  it('skips exports that are not components: lowercase, constants, two parameters', async () => {
    const result = await discover({ root: fixture('discover-basic') });
    expect(result.components.filter((c) => c.file === 'src/components/helpers.tsx')).toEqual([]);
    expect(result.problems.filter((p) => p.file === 'src/components/helpers.tsx')).toEqual([]);
  });

  it('uses the given category and include globs', async () => {
    const result = await discover({
      root: fixture('discover-basic'),
      include: ['src/components/Size*.tsx', 'src/components/Toggle*.tsx'],
      category: '내 컴포넌트',
    });
    expect(names(result)).toEqual(['SizeEnum', 'ToggleFlag']);
    expect(result.components.every((c) => c.manifest.category === '내 컴포넌트')).toBe(true);
    expect(result.problems).toEqual([]);
  });

  it('returns an empty result for an empty include list', async () => {
    const result = await discover({ root: fixture('discover-basic'), include: [] });
    expect(result).toEqual({ components: [], problems: [], source: 'types' });
  });
});

describe('discover — empty repos', () => {
  it('returns an empty list for an empty components folder', async () => {
    const result = await discover({ root: fixture('discover-empty') });
    expect(result).toEqual({ components: [], problems: [], source: 'types' });
  });

  it('returns an empty list when the repo has no src folder at all', async () => {
    const root = await scratchRepo('no-src', { 'README.md': '# 비어 있음\n' });
    const result = await discover({ root });
    expect(result).toEqual({ components: [], problems: [], source: 'types' });
  });
});

describe('discover — options', () => {
  it('rejects a relative root', async () => {
    await expect(discover({ root: 'fixtures/repos/discover-basic' })).rejects.toThrow(TypeError);
  });

  it('rejects a root that does not exist or is a file', async () => {
    await expect(discover({ root: path.join(TMP, 'missing') })).rejects.toThrow(
      'root 폴더가 없습니다',
    );
    const root = await scratchRepo('file-root', { 'a.txt': 'x' });
    await expect(discover({ root: path.join(root, 'a.txt') })).rejects.toThrow(
      'root 폴더가 없습니다',
    );
  });

  it('rejects a blank category', async () => {
    await expect(discover({ root: fixture('discover-basic'), category: '  ' })).rejects.toThrow(
      'category가 비어 있습니다',
    );
  });
});

describe('discover — linkly.components.ts', () => {
  it('reads the config instead of the types: DataGrid kept, the identifier entry reported', async () => {
    const result = await discover({ root: fixture('discover-config') });
    expect(result).toEqual({
      source: 'config',
      components: [
        {
          file: 'linkly.components.ts',
          manifest: {
            name: 'DataGrid',
            category: '데이터',
            importPath: '@/components/DataGrid',
            props: {
              rows: { type: 'data', shape: 'array' },
              dense: { type: 'boolean', default: false },
              size: { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md' },
              onRowClick: { type: 'event', signature: '(row: Row) => void' },
            },
            slots: { toolbar: { allow: ['Button', 'Input'] } },
            style: { target: 'className' },
            defaultSize: { width: 'fill', height: 320 },
            canHaveChildren: false,
          },
          hidden: [],
        },
      ],
      problems: [
        {
          file: 'linkly.components.ts',
          message:
            '2번째 항목: props.size.options의 값이 리터럴이 아닙니다(문자열·숫자·불리언·null·배열·객체만 읽습니다)',
        },
      ],
    });
    // src/components/NotInConfig.tsx is a component, but type discovery did not run.
    expect(names(result)).not.toContain('NotInConfig');
  });

  it('reports a config with a syntax error and does not fall back to the types', async () => {
    const root = await scratchRepo('config-broken', {
      'linkly.components.ts': 'export default [\n  { name: "A", \n',
      'src/components/Button.tsx': component('Button'),
    });
    const result = await discover({ root });
    expect(result.source).toBe('config');
    expect(result.components).toEqual([]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]?.file).toBe('linkly.components.ts');
    expect(result.problems[0]?.message).toMatch(/^3번째 줄: /);
  });

  it('reports entries that are not literal manifests and keeps the valid ones', async () => {
    const manifest = (name: string, extra = '') =>
      `{ name: '${name}', category: '기본', importPath: '@/x', props: {}, style: { target: 'wrapper' }, defaultSize: { width: 'hug', height: 'hug' }, canHaveChildren: false${extra} }`;
    const root = await scratchRepo('config-mixed', {
      'linkly.components.ts': [
        'export default [',
        `  defineComponent(Zeta, ${manifest('Zeta')}),`,
        `  ${manifest('Alpha')},`,
        `  ${manifest('Alpha')},`,
        `  defineComponent(${manifest('NoId')}),`,
        `  ${manifest('Tpl', ', description: `x`')},`,
        `  ${manifest('Bad', ", label: ''")},`,
        `  ${manifest('Proto', ', __proto__: { x: 1 }')},`,
        '] as const;',
      ].join('\n'),
    });
    const result = await discover({ root });
    expect(names(result)).toEqual(['Alpha', 'Zeta']);
    expect(result.components[1]?.manifest).not.toHaveProperty('component');
    expect(result.problems.map((p) => p.message)).toEqual([
      '4번째 항목: defineComponent(식별자, 객체 리터럴) 또는 객체 리터럴이 아닙니다',
      '5번째 항목: description의 값이 리터럴이 아닙니다(문자열·숫자·불리언·null·배열·객체만 읽습니다)',
      '6번째 항목: 매니페스트가 규칙에 맞지 않습니다 — label: must not be blank',
      expect.stringMatching(/^7번째 항목: 매니페스트가 규칙에 맞지 않습니다 — /),
      '이름 겹침: Alpha은(는) linkly.components.ts에도 있어 뺐습니다',
    ]);
  });

  it('reports a config whose default export is not an array literal', async () => {
    const root = await scratchRepo('config-object', {
      'linkly.components.ts': 'const all = [];\nexport default all;\n',
    });
    const result = await discover({ root });
    expect(result).toEqual({
      source: 'config',
      components: [],
      problems: [
        { file: 'linkly.components.ts', message: 'default export가 배열 리터럴이 아닙니다' },
      ],
    });
  });
});

describe('discover — discover-edge (hidden props, events, names)', () => {
  it('hides each unsupported prop with its reason; key and ref are skipped silently', async () => {
    const result = await discover({ root: fixture('discover-edge') });
    const found = result.components.find((c) => c.manifest.name === 'HiddenReasons');
    expect(found?.manifest.props).toEqual({ id: { type: 'text', default: 'id' } });
    expect(found?.hidden).toEqual([
      { prop: 'inputRef', reason: 'ref는 지원하지 않습니다' },
      {
        prop: 'renderFooter',
        reason: 'render prop(ReactNode를 돌려주는 함수)은 지원하지 않습니다',
      },
      { prop: 'columns', reason: '숫자 리터럴 유니온은 지원하지 않습니다' },
      { prop: 'value', reason: '여러 종류가 섞인 유니온은 지원하지 않습니다' },
      { prop: 'mode', reason: '문자열 리터럴은 2~50개일 때만 선택지로 바꿉니다' },
      { prop: 'pair', reason: '튜플은 지원하지 않습니다' },
      { prop: 'format', reason: '값을 돌려주는 함수는 지원하지 않습니다' },
      {
        prop: 'callback',
        reason: '이벤트 prop 이름은 on 다음에 대문자로 시작해야 합니다(onClick)',
      },
      { prop: 'aria-label', reason: 'prop 이름이 JS 식별자가 아닙니다' },
    ]);
  });

  it('keeps plain parameter types in event signatures and turns the rest into unknown', async () => {
    const result = await discover({ root: fixture('discover-edge') });
    const found = result.components.find((c) => c.manifest.name === 'EventSignatures');
    expect(found?.manifest.props).toEqual({
      onSave: { type: 'event', signature: '(row: unknown, index: number) => void' },
      onPick: { type: 'event', signature: "(value: 'b' | 'a', note?: string) => void" },
      onDone: { type: 'event', signature: '() => void' },
      onMany: { type: 'event', signature: '(...ids: string[]) => void' },
      onOpen: { type: 'event', signature: '(arg1: unknown) => void' },
      onFlag: { type: 'event', signature: '(flag: boolean) => void' },
      onMaybe: { type: 'event', signature: '() => void' },
    });
    expect(found?.hidden).toEqual([]);
  });

  it('drops the second component with a clashing name and reports it', async () => {
    const result = await discover({ root: fixture('discover-edge') });
    expect(result.components.filter((c) => c.manifest.name === 'Badge')).toEqual([
      expect.objectContaining({ file: 'src/components/a/Badge.tsx' }),
    ]);
    expect(result.problems).toContainEqual({
      file: 'src/components/b/Badge.tsx',
      message: '이름 겹침: Badge은(는) src/components/a/Badge.tsx에도 있어 뺐습니다',
    });
  });

  it('handles memo, export lists, index files, aliased intersections and untyped props', async () => {
    const result = await discover({ root: fixture('discover-edge') });
    const byName = new Map(result.components.map((c) => [c.manifest.name, c]));
    expect(names(result)).toEqual([
      'EventSignatures',
      'HiddenReasons',
      'Panel',
      'Untyped',
      'Renamed',
      'Wrapped',
      'Badge',
    ]);
    expect(byName.get('Wrapped')?.manifest.props).toEqual({
      label: { type: 'text', default: 'label' },
    });
    expect(byName.get('Renamed')?.manifest).toMatchObject({
      exportName: 'Renamed',
      props: { visible: { type: 'boolean', default: true } },
    });
    expect(byName.get('Panel')?.manifest).toMatchObject({
      importPath: '@/components/Panel',
      props: { count: { type: 'number', default: 0 } },
    });
    expect(byName.get('Untyped')?.hidden).toEqual([
      { prop: 'props', reason: 'props 타입을 해석하지 못했습니다' },
    ]);
    expect(result.problems).toContainEqual({
      file: 'src/components/Anonymous.tsx',
      message: '이름 없는 default export',
    });
  });
});

describe('discover — schema', () => {
  it.each(['discover-basic', 'discover-edge', 'discover-config'])(
    'every manifest from %s passes componentManifestSchema',
    async (name) => {
      const result = await discover({ root: fixture(name) });
      expect(result.components.length).toBeGreaterThan(0);
      for (const { manifest } of result.components) {
        expect(componentManifestSchema.safeParse(manifest).success).toBe(true);
      }
    },
  );
});

describe('discover — safety and limits', () => {
  it('ignores symbolic links, node_modules, dist and .git', async () => {
    const root = await scratchRepo('links', {
      'src/components/Real.tsx': component('Real'),
      'outside/Outside.tsx': component('Outside'),
      'src/components/node_modules/Dep.tsx': component('Dep'),
      'src/components/dist/Built.tsx': component('Built'),
      'src/components/.git/Hidden.tsx': component('Hidden'),
    });
    await symlink(
      path.join(root, 'src/components/Real.tsx'),
      path.join(root, 'src/components/Linked.tsx'),
    );
    await symlink(path.join(root, 'outside'), path.join(root, 'src/components/outside'));
    const result = await discover({ root });
    expect(names(result)).toEqual(['Real']);
    expect(result.problems).toEqual([]);
  });

  it('reads a file of exactly 1 MB and reports one byte more as too big', async () => {
    /** A component file padded with a comment to exactly `bytes` bytes (ASCII). */
    const sized = (name: string, bytes: number): string => {
      const head = `${component(name)}//`;
      return `${head}${'x'.repeat(bytes - head.length - 1)}\n`;
    };
    const MB = 1024 * 1024;
    const root = await scratchRepo('big', {
      'src/components/Exact.tsx': sized('Exact', MB),
      'src/components/Huge.tsx': sized('Huge', MB + 1),
      'src/components/Small.tsx': component('Small'),
    });
    expect(Buffer.byteLength(sized('Exact', MB))).toBe(MB);
    const result = await discover({ root });
    expect(names(result)).toEqual(['Exact', 'Small']);
    expect(result.problems).toEqual([
      { file: 'src/components/Huge.tsx', message: '파일이 너무 큽니다(1 MB 초과)' },
    ]);
  });

  it('checks exactly 500 files with no problem, and only the first 500 of 501 with one', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 500; i += 1) {
      const name = `C${String(i).padStart(3, '0')}`;
      files[`src/components/${name}.tsx`] = component(name);
    }
    const root = await scratchRepo('many', files);
    const exact = await discover({ root });
    expect(exact.components).toHaveLength(500);
    expect(exact.problems).toEqual([]);

    await writeFile(path.join(root, 'src/components/C500.tsx'), component('C500'));
    const over = await discover({ root });
    expect(over.components).toHaveLength(500);
    expect(names(over).at(-1)).toBe('C499');
    expect(over.problems).toEqual([
      { file: '.', message: '검사할 파일이 500개를 넘어 앞 500개만 검사했습니다(전체 501개)' },
    ]);
  }, 60_000);

  it('drops a tsconfig paths target that leads outside root', async () => {
    // Were "../outside/*" kept, the in-memory project would map it to /outside/*,
    // the repo's own outside/ folder, and Row would resolve.
    const root = await scratchRepo('paths-outside', {
      'outside/types.ts': 'export interface Row { id: string }\n',
      'src/components/Rows.tsx':
        "import type { Row } from '@/types';\nexport function Rows({ rows }: { rows: Row[] }) {\n  return <ul>{rows.length}</ul>;\n}\n",
      'tsconfig.json':
        '{ "compilerOptions": { "paths": { "@/*": ["../../../etc/*", "../outside/*"] } } }\n',
    });
    const result = await discover({ root });
    expect(result.components[0]?.manifest.props).toEqual({
      rows: { type: 'data', shape: 'array' },
    });
    expect(result.problems).toEqual([]);
  });

  it('reports a folder it cannot read and discovers the rest', async (context) => {
    if (process.getuid?.() === 0) context.skip();
    const root = await scratchRepo('locked', {
      'src/components/Open.tsx': component('Open'),
      'src/components/locked/Hidden.tsx': component('Hidden'),
    });
    const dir = path.join(root, 'src/components/locked');
    await chmod(dir, 0o000);
    locked.push(dir);
    const result = await discover({ root });
    expect(names(result)).toEqual(['Open']);
    expect(result.problems).toEqual([
      { file: 'src/components/locked', message: '읽을 수 없습니다: EACCES' },
    ]);
  });

  it('reports a file nested too deep to parse and discovers the rest', async () => {
    const depth = 400_000;
    const root = await scratchRepo('deep', {
      'src/components/Deep.tsx': `export const deep = ${'['.repeat(depth)}${']'.repeat(depth)};\n`,
      'src/components/Parens.tsx': `export const parens = ${'('.repeat(depth)}1${')'.repeat(depth)};\n`,
      'src/components/Open.tsx': component('Open'),
    });
    const result = await discover({ root });
    expect(names(result)).toEqual(['Open']);
    expect(result.problems.map((p) => p.file)).toEqual([
      'src/components/Deep.tsx',
      'src/components/Parens.tsx',
    ]);
    for (const problem of result.problems)
      expect(problem.message).toMatch(/^분석하지 못했습니다: /);
  }, 30_000);

  it('resolves @/ imports only through tsconfig paths, following a relative extends', async () => {
    const files = {
      'src/types.ts': 'export interface Row { id: string }\n',
      'src/components/Rows.tsx':
        "import type { Row } from '@/types';\nexport function Rows({ rows }: { rows: Row[] }) {\n  return <ul>{rows.length}</ul>;\n}\n",
    };
    const without = await discover({ root: await scratchRepo('no-tsconfig', files) });
    // Row is unresolved: still an array, but its fields are unknown.
    expect(without.components[0]?.manifest.props).toEqual({
      rows: { type: 'data', shape: 'array' },
    });

    const withPaths = await discover({
      root: await scratchRepo('extends', {
        ...files,
        'tsconfig.json': '{ "extends": "./config/base", /* JSONC */ }\n',
        'config/base.json': '{ "compilerOptions": { "paths": { "@/*": ["../src/*"] } } }\n',
      }),
    });
    expect(withPaths.components[0]?.manifest.props).toEqual({
      rows: { type: 'data', shape: 'array', fields: { id: 'string' } },
    });
  });

  it('does not read a tsconfig extends through a linked folder that leads outside root', async () => {
    const outside = await scratchRepo('outside-config', {
      'base.json': '{ "compilerOptions": { "paths": { "@/*": ["../src/*"] } } }\n',
    });
    const root = await scratchRepo('linked-extends', {
      'src/types.ts': 'export interface Row { id: string }\n',
      'src/components/Rows.tsx':
        "import type { Row } from '@/types';\nexport function Rows({ rows }: { rows: Row[] }) {\n  return <ul>{rows.length}</ul>;\n}\n",
      'tsconfig.json': '{ "extends": "./config/base.json" }\n',
    });
    await symlink(outside, path.join(root, 'config'));
    const result = await discover({ root });
    expect(result.components[0]?.manifest.props).toEqual({
      rows: { type: 'data', shape: 'array' },
    });
    expect(result.problems).toEqual([]);
  });

  it('does not run the repo code', async () => {
    const marker = path.join(TMP, 'ran.txt');
    const root = await scratchRepo('side-effects', {
      'src/components/Evil.tsx': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n${component('Evil')}`,
      'linkly.components.ts': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default [];\n`,
    });
    const result = await discover({ root });
    expect(result).toEqual({ components: [], problems: [], source: 'config' });
    await expect(import('node:fs/promises').then((fs) => fs.access(marker))).rejects.toThrow();
  });
});

/** Discovers one scratch component file and returns its only component. */
async function discoverOne(name: string, source: string) {
  const root = await scratchRepo(name, { [`src/components/${name}.tsx`]: source });
  const result = await discover({ root });
  expect(result.problems).toEqual([]);
  expect(result.components).toHaveLength(1);
  return result.components[0];
}

const literals = (count: number): string =>
  Array.from({ length: count }, (_, i) => `'v${i}'`).join(' | ');

describe('discover — type edge cases', () => {
  it('finishes quickly on a self-referencing type with 40 keys in a generic component', async () => {
    const keys = Array.from({ length: 40 }, (_, i) => `k${i}: Tree;`).join(' ');
    const found = await discoverOne(
      'Forest',
      `type Tree = { ${keys} };\nexport function Forest<T>({ tree }: { tree: Tree; item: T; flat: Tree }) {\n  return <div>{String(tree)}</div>;\n}\n`,
    );
    expect(found?.manifest.props).toEqual({
      tree: { type: 'data', shape: 'object' },
      flat: { type: 'data', shape: 'object' },
    });
    expect(found?.hidden).toEqual([{ prop: 'item', reason: '제네릭 타입은 지원하지 않습니다' }]);
  }, 2000);

  it('hides lib and class object types, keeps repo object types', async () => {
    const found = await discoverOne(
      'Dated',
      [
        'class Point { x = 0; y = 0; }',
        'interface Meta { title: string }',
        'export function Dated(props: { createdAt: Date; tags: Map<string, string>; at: Point; meta: Meta; inline: { n: number } }) {',
        '  return <div>{props.meta.title}</div>;',
        '}',
      ].join('\n'),
    );
    expect(found?.manifest.props).toEqual({
      meta: { type: 'data', shape: 'object', fields: { title: 'string' } },
      inline: { type: 'data', shape: 'object', fields: { n: 'number' } },
    });
    expect(found?.hidden).toEqual([
      { prop: 'createdAt', reason: '지원하지 않는 객체 타입입니다' },
      { prop: 'tags', reason: '지원하지 않는 객체 타입입니다' },
      { prop: 'at', reason: '지원하지 않는 객체 타입입니다' },
    ]);
  });

  it('keeps at most 50 string literals in an event parameter, else unknown', async () => {
    const found = await discoverOne(
      'Picker',
      `export function Picker(props: { onFifty: (v: ${literals(50)}) => void; onMany: (v: ${literals(51)}) => void }) {\n  return <div>{String(props.onFifty)}</div>;\n}\n`,
    );
    expect(found?.manifest.props['onFifty']).toEqual({
      type: 'event',
      signature: `(v: ${literals(50)}) => void`,
    });
    expect(found?.manifest.props['onMany']).toEqual({
      type: 'event',
      signature: '(v: unknown) => void',
    });
  });

  it('turns exactly 50 string literals into an enum and hides 51', async () => {
    const found = await discoverOne(
      'Choice',
      `export function Choice(props: { fifty: ${literals(50)}; many: ${literals(51)} }) {\n  return <div>{props.fifty}</div>;\n}\n`,
    );
    expect(found?.manifest.props).toEqual({
      fifty: {
        type: 'enum',
        options: Array.from({ length: 50 }, (_, i) => `v${i}`),
        default: 'v0',
      },
    });
    expect(found?.hidden).toEqual([
      { prop: 'many', reason: '문자열 리터럴은 2~50개일 때만 선택지로 바꿉니다' },
    ]);
  });

  it('gives array rows no fields when one field is not a string, number or boolean', async () => {
    const found = await discoverOne(
      'Rows',
      'export function Rows(props: { rows: { id: string; meta: object }[]; ok: { id: string }[] }) {\n  return <div>{props.rows.length}</div>;\n}\n',
    );
    expect(found?.manifest.props).toEqual({
      rows: { type: 'data', shape: 'array' },
      ok: { type: 'data', shape: 'array', fields: { id: 'string' } },
    });
  });
});

describe('discover — default exports through memo and forwardRef', () => {
  it.each([
    ['memo of a function declaration', 'function Foo', 'memo(Foo)'],
    ['forwardRef of a function declaration', 'function Foo', 'forwardRef(Foo)'],
    ['memo of an arrow const', 'const Foo = ', 'memo(Foo)'],
    ['forwardRef of an arrow const', 'const Foo = ', 'forwardRef(Foo)'],
  ])('names %s after Foo', async (_label, head, wrapped) => {
    const body = head.startsWith('function')
      ? `${head}({ label }: { label: string }) {\n  return <span>{label}</span>;\n}`
      : `${head}({ label }: { label: string }) => <span>{label}</span>;`;
    const found = await discoverOne(
      'Foo',
      `import { forwardRef, memo } from 'react';\n${body}\nexport default ${wrapped};\n`,
    );
    expect(found?.manifest).toMatchObject({ name: 'Foo', props: { label: { type: 'text' } } });
    expect(found?.manifest).not.toHaveProperty('exportName');
  });

  it('still reports an anonymous function wrapped in memo', async () => {
    const root = await scratchRepo('anon-memo', {
      'src/components/Anon.tsx':
        "import { memo } from 'react';\nexport default memo(() => <i />);\n",
    });
    const result = await discover({ root });
    expect(result).toEqual({
      components: [],
      problems: [{ file: 'src/components/Anon.tsx', message: '이름 없는 default export' }],
      source: 'types',
    });
  });
});

describe('discover — starting values of required props', () => {
  it('vendor-acme StatusBadge: status gets the first Status option, label its own name', async () => {
    const result = await discover({ root: fixture('vendor-acme') });
    const badge = result.components.find((c) => c.manifest.name === 'StatusBadge');
    expect(badge?.manifest.props).toEqual({
      status: { type: 'enum', options: ['ok', 'warn', 'error'], default: 'ok' },
      label: { type: 'text', default: 'label' },
    });
    expect(componentManifestSchema.safeParse(badge?.manifest).success).toBe(true);
  });

  it('fills every required kind and leaves optional, initialized and defaultProps props alone', async () => {
    const found = await discoverOne(
      'Mixed',
      [
        "type Tone = 'calm' | 'loud';",
        'type Row = { id: string };',
        'export function Mixed({ size = SIZE, tag = "b" }: {',
        '  title: string; tone: Tone; open: boolean; count: number;',
        '  note?: string; mood?: Tone; on?: boolean; step?: number;',
        '  size: number; tag: string; hint: string; shown: boolean;',
        '  icon: React.ReactNode; onPick: () => void; rows: Row[]; maybe: string | undefined;',
        '}) {',
        '  return <div>{size}{tag}</div>;',
        '}',
        'const SIZE = 3;',
        "Mixed.defaultProps = { hint: 'x', 'shown': true };",
        '',
      ].join('\n'),
    );
    expect(found?.manifest.props).toEqual({
      title: { type: 'text', default: 'title' },
      tone: { type: 'enum', options: ['calm', 'loud'], default: 'calm' },
      open: { type: 'boolean', default: false },
      count: { type: 'number', default: 0 },
      note: { type: 'text' },
      mood: { type: 'enum', options: ['calm', 'loud'] },
      on: { type: 'boolean' },
      step: { type: 'number' },
      size: { type: 'number' },
      tag: { type: 'text', default: 'b' },
      hint: { type: 'text' },
      shown: { type: 'boolean' },
      icon: { type: 'slot' },
      onPick: { type: 'event', signature: '() => void' },
      rows: { type: 'data', shape: 'array', fields: { id: 'string' } },
      maybe: { type: 'text', default: 'maybe' },
    });
    expect(componentManifestSchema.safeParse(found?.manifest).success).toBe(true);
  });

  it('reads defaultProps set on the inner function of a memo export', async () => {
    const found = await discoverOne(
      'Memoed',
      [
        "import { memo } from 'react';",
        'function Inner({ title, sub }: { title: string; sub: string }) {',
        '  return <h1>{title}{sub}</h1>;',
        '}',
        "Inner.defaultProps = { sub: 's' };",
        'export const Memoed = memo(Inner);',
        '',
      ].join('\n'),
    );
    expect(found?.manifest.props).toEqual({
      title: { type: 'text', default: 'title' },
      sub: { type: 'text' },
    });
  });

  it('puts nothing in for a required prop the detection hid (error)', async () => {
    const found = await discoverOne(
      'Opaque',
      'export function Opaque(props: { value: unknown; pair: [string, number]; label: string }) {\n  return <div>{props.label}</div>;\n}\n',
    );
    expect(found?.manifest.props).toEqual({ label: { type: 'text', default: 'label' } });
    expect(found?.hidden).toEqual([
      { prop: 'value', reason: '타입을 해석하지 못했습니다' },
      { prop: 'pair', reason: '튜플은 지원하지 않습니다' },
    ]);
  });

  it('gives a component with no props an empty props object (boundary)', async () => {
    const found = await discoverOne(
      'Divider',
      'export function Divider() {\n  return <hr />;\n}\n',
    );
    expect(found?.manifest.props).toEqual({});
    expect(found?.hidden).toEqual([]);
  });
});

describe('discover — config nesting limit', () => {
  /** A config entry with an `extra` value nested `levels` arrays deep (the entry is depth 0). */
  const nested = (levels: number): string =>
    `export default [{ name: 'Deep', category: '기본', importPath: '@/x', props: {}, style: { target: 'wrapper' }, defaultSize: { width: 'hug', height: 'hug' }, canHaveChildren: false, extra: ${'['.repeat(levels)}${']'.repeat(levels)} }];\n`;

  it('reads 64 levels (then the schema refuses the extra key) and refuses 65', async () => {
    const ok = await discover({
      root: await scratchRepo('nest-64', { 'linkly.components.ts': nested(64) }),
    });
    expect(ok.problems).toHaveLength(1);
    expect(ok.problems[0]?.message).toMatch(/^1번째 항목: 매니페스트가 규칙에 맞지 않습니다 — /);

    const deep = await discover({
      root: await scratchRepo('nest-65', { 'linkly.components.ts': nested(65) }),
    });
    expect(deep.components).toEqual([]);
    expect(deep.problems).toHaveLength(1);
    expect(deep.problems[0]?.message).toMatch(
      /^1번째 항목: extra(\[0\])+: 64단계보다 깊게 중첩되어 있습니다$/,
    );
  });
});
