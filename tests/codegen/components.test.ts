// Local components in generated code: the components fixture as golden files,
// the props each exposed value becomes, the errors, and a type check of the
// whole project the way its own tsconfig would.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CodegenError,
  generatePage,
  generateProject,
  type GeneratedProject,
} from '../../packages/codegen/src/index';
import {
  parseDocument,
  type CanvasDocument,
  type CanvasNode,
  type ComponentDef,
} from '../../packages/ir/src/index';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '../../packages/registry/src/index';
import { manifests } from '../../packages/ui-kit/src/manifests';
import { UI_KIT_SOURCES } from '../../packages/ui-kit/src/sources.generated';
import { UI_KIT_CSS } from '../../packages/ui-kit/src/styles';
import { formatDiagnostics, typecheck } from './typecheck';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

function loadFixture(): CanvasDocument {
  const text = readFileSync(`${REPO}fixtures/documents/components.json`, 'utf8');
  const parsed = parseDocument(JSON.parse(text));
  if (!parsed.ok) throw new Error(`components.json: ${JSON.stringify(parsed.issues)}`);
  return parsed.doc;
}

function uiKitRegistry(): Registry {
  const pack: ComponentPack = {
    id: '@linkly/ui-kit',
    version: '0.1.0',
    dependencies: { react: '^19.0.0' },
    source: { files: { ...UI_KIT_SOURCES, 'ui-kit.css': UI_KIT_CSS }, globalCss: ['ui-kit.css'] },
    components: Object.values(manifests).map((m) => defineComponent({ displayName: m.name }, m)),
  };
  const registry = createRegistry();
  registry.registerPack(pack);
  return registry;
}

const generate = (doc: CanvasDocument) => generateProject(doc, { registry: uiKitRegistry() });

const contentOf = (project: Pick<GeneratedProject, 'files'>, path: string): string => {
  const file = project.files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no ${path}`);
  return file.content;
};

/** A generated file without its two header lines. */
const body = (content: string): string => content.split('\n').slice(2).join('\n');

const USER_CARD = 'src/components/UserCard/UserCard.tsx';
const TEAM_BLOCK = 'src/components/TeamBlock/TeamBlock.tsx';
const VIEW = 'src/pages/Team/Team.view.tsx';

/** The error generateProject rejects with. */
async function failure(doc: CanvasDocument): Promise<CodegenError> {
  const error: unknown = await generate(doc).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

const nodeOf = (doc: CanvasDocument, id: string): CanvasNode => doc.nodes[id] as CanvasNode;
const userCard = (doc: CanvasDocument): ComponentDef =>
  doc.components['comp_user_card'] as ComponentDef;

describe('local components in code (components fixture)', () => {
  it('writes each component once, in name order, as generated files beside the page', async () => {
    const project = await generate(loadFixture());
    const paths = project.files
      .filter((f) => f.path.startsWith('src/components/') || f.path.startsWith('src/pages/'))
      .map((f) => [f.path, f.kind]);
    expect(paths).toEqual([
      ['src/components/TeamBlock/TeamBlock.module.css', 'generated'],
      ['src/components/TeamBlock/TeamBlock.module.css.d.ts', 'generated'],
      ['src/components/TeamBlock/TeamBlock.tsx', 'generated'],
      ['src/components/UserCard/UserCard.module.css', 'generated'],
      ['src/components/UserCard/UserCard.module.css.d.ts', 'generated'],
      ['src/components/UserCard/UserCard.tsx', 'generated'],
      ['src/pages/Team/Team.module.css', 'generated'],
      ['src/pages/Team/Team.module.css.d.ts', 'generated'],
      ['src/pages/Team/Team.tsx', 'developer'],
      ['src/pages/Team/Team.view.tsx', 'generated'],
    ]);
    for (const path of [USER_CARD, TEAM_BLOCK, VIEW]) {
      expect(contentOf(project, path)).toMatch(/^\/\/ 자동 생성 파일\..*\n\/\/ lc-hash: /);
    }
  });

  it('matches the golden files', async () => {
    const project = await generate(loadFixture());
    for (const file of project.files) {
      if (!/^src\/(components|pages)\//.test(file.path)) continue;
      await expect(file.content).toMatchFileSnapshot(
        `./__golden__/components/${basename(file.path)}.snap`,
      );
    }
  });

  it('passes only the overridden props to each instance, as literals', async () => {
    const view = contentOf(await generate(loadFixture()), VIEW);
    expect(view).toContain("import { UserCard } from '@/components/UserCard/UserCard';");
    expect(view).toContain('<UserCard />');
    // { } " ' < in an override: an attribute string, " as &quot; (JSX decodes it).
    expect(view).toContain(`<UserCard name="이영희" role="{팀} &quot;디자인&quot; <A> 'B'" />`);
    expect(view).toMatch(
      /<UserCard\s+name="박지민"\s+role="개발자"\s+background="#ffe066"\s+borderWidth=\{4\}\s+opacity=\{0\.6\}\s+nameSize=\{24\}\s+\/>/,
    );
    expect(view).toContain('<TeamBlock title="팀 리더" />');
    // n_team_plain sets nothing, so its props.text target gets no attribute either.
    expect(view).toContain('<div className={styles.teamBlock2}>\n        <TeamBlock />\n');
  });

  it('lists component files in name order where nothing sorts them again (generatePage)', async () => {
    const page = await generatePage(loadFixture(), 'page_team', { registry: uiKitRegistry() });
    const view = contentOf(page, VIEW);
    // Found in tree order: UserCard first, TeamBlock after it.
    expect(view.indexOf('<UserCard')).toBeLessThan(view.indexOf('<TeamBlock'));
    const folders = page.files
      .filter((f) => f.path.startsWith('src/components/'))
      .map((f) => f.path.split('/')[2]);
    expect(folders).toEqual([
      'TeamBlock',
      'TeamBlock',
      'TeamBlock',
      'UserCard',
      'UserCard',
      'UserCard',
    ]);
  });

  it('turns a token override of a text-valued style into the canvas variable', async () => {
    const view = contentOf(await generate(loadFixture()), VIEW);
    expect(view).toContain('<UserCard name="정토큰" background="var(--color-brand)" />');
  });

  it('renders each exposed value as props.x ?? the component value', async () => {
    const project = await generate(loadFixture());
    const card = body(contentOf(project, USER_CARD));
    expect(card).toContain("{props.name ?? '김철수'}");
    expect(card).toContain(
      '...(props.background === undefined ? undefined : { background: props.background })',
    );
    // px for a length, none for opacity, and solid with a border width (no border style on the node).
    expect(card).toMatch(
      /\.\.\.\(props\.borderWidth === undefined\s+\? undefined\s+: \{ borderWidth: `\$\{props\.borderWidth\}px`, borderStyle: 'solid' \}\)/,
    );
    expect(card).toContain(
      '...(props.opacity === undefined ? undefined : { opacity: props.opacity })',
    );
    expect(card).toContain(
      'style={props.nameSize === undefined ? undefined : { fontSize: `${props.nameSize}px` }}',
    );
    const team = body(contentOf(project, TEAM_BLOCK));
    expect(team).toContain("text={props.title ?? '리더'}");
    // The nested instance is a component import too, with its own overrides.
    expect(team).toContain('<UserCard name="최리더" background="#8ce99a" />');
  });

  it('types text and string styles as string, a pack prop from its manifest', async () => {
    const project = await generate(loadFixture());
    expect(body(contentOf(project, USER_CARD))).toContain(
      [
        'export interface UserCardProps {',
        '  background?: string;',
        '  borderWidth?: number;',
        '  name?: string;',
        '  nameSize?: number;',
        '  opacity?: number;',
        '  role?: string;',
        '}',
      ].join('\n'),
    );
    expect(body(contentOf(project, TEAM_BLOCK))).toContain(
      ['export interface TeamBlockProps {', '  title?: string;', '}'].join('\n'),
    );
  });

  it('types a numeric style as number (px added inline), a keyword style as its options', async () => {
    const doc = loadFixture();
    doc.components['comp_user_card'] = {
      ...userCard(doc),
      props: [
        ...userCard(doc).props,
        { name: 'pad', target: { node: 'uc_root', field: 'style.paddingTop' } },
        { name: 'weight', target: { node: 'uc_role', field: 'style.fontWeight' } },
        { name: 'align', target: { node: 'uc_role', field: 'style.textAlign' } },
      ],
    };
    const card = body(contentOf(await generate(doc), USER_CARD));
    expect(card).toContain('  pad?: number;');
    expect(card).toContain('  weight?: number;');
    expect(card).toContain("  align?: 'left' | 'center' | 'right';");
    expect(card).toContain(
      '...(props.pad === undefined ? undefined : { paddingTop: `${props.pad}px` })',
    );
    expect(card).toContain(
      '...(props.weight === undefined ? undefined : { fontWeight: props.weight })',
    );
  });

  it('type-checks the whole project with its own tsconfig settings, no diagnostics', async () => {
    const project = await generate(loadFixture());
    const files = Object.fromEntries(
      project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
    );
    expect(Object.keys(files)).toEqual(expect.arrayContaining([USER_CARD, TEAM_BLOCK, VIEW]));
    const diagnostics = typecheck(files, { viteClient: true });
    console.log(`components project type-check diagnostics: ${diagnostics.length}`);
    expect(formatDiagnostics(diagnostics)).toBe('');
    expect(diagnostics).toHaveLength(0);
  });

  it('the type check is not blind: a wrong prop type on an instance fails', async () => {
    const project = await generate(loadFixture());
    const files = Object.fromEntries(
      project.files.filter((f) => /\.tsx?$/.test(f.path)).map((f) => [f.path, f.content]),
    );
    files['src/Bad.tsx'] = [
      "import { UserCard } from '@/components/UserCard/UserCard';",
      'export const Bad = () => <UserCard name={1} />;',
      '',
    ].join('\n');
    expect(formatDiagnostics(typecheck(files, { viteClient: true }))).toContain(
      "Type 'number' is not assignable to type 'string'",
    );
  });

  it('writes a component used on two pages once', async () => {
    const doc = loadFixture();
    doc.pages['page_other'] = { id: 'page_other', name: 'Other', route: '/other', root: 'o_root' };
    doc.nodes['o_root'] = { ...nodeOf(doc, 'n_root'), id: 'o_root', children: ['o_card'] };
    doc.nodes['o_card'] = { ...nodeOf(doc, 'n_card_text'), id: 'o_card' };
    const project = await generate(doc);
    expect(project.files.filter((f) => f.path === USER_CARD)).toHaveLength(1);
    expect(contentOf(project, 'src/pages/Other/Other.view.tsx')).toContain('<UserCard name=');
    // generatePage alone carries the component files its view imports.
    const page = await generatePage(doc, 'page_other', { registry: uiKitRegistry() });
    expect(page.files.map((f) => f.path)).toContain(USER_CARD);
  });

  it('gives the same bytes for the same document', async () => {
    const [a, b] = await Promise.all([generate(loadFixture()), generate(loadFixture())]);
    expect(a.files.map((f) => f.content)).toEqual(b.files.map((f) => f.content));
    expect(a.files.length).toBeGreaterThan(0);
  });
});

describe('local component errors', () => {
  it('rejects a component named like a page, naming both', async () => {
    const doc = loadFixture();
    doc.components['comp_user_card'] = { ...userCard(doc), name: 'Team' };
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_NAME_COLLISION');
    expect(error.message).toContain('Team');
    expect(error.message).toContain('page_team');
  });

  it('rejects a component named like a pack component the same file imports', async () => {
    const doc = loadFixture();
    doc.components['comp_user_card'] = { ...userCard(doc), name: 'Heading' };
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_NAME_COLLISION');
    expect(error.message).toContain('@linkly/ui-kit/Heading');
    expect(error.nodeId).toBe('tb_leader');
  });

  it('rejects a binding inside a component tree', async () => {
    const doc = loadFixture();
    nodeOf(doc, 'tb_heading').props = { text: { bind: 'leader.title' }, level: '3' };
    doc.components['comp_team_block'] = {
      ...(doc.components['comp_team_block'] as ComponentDef),
      props: [],
    };
    const error = await failure(doc);
    expect(error.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(error.nodeId).toBe('tb_heading');
  });

  it('rejects an event inside a component tree', async () => {
    const doc = loadFixture();
    nodeOf(doc, 'uc_name').events = { onClick: 'onPick' };
    const error = await failure(doc);
    expect(error.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(error.nodeId).toBe('uc_name');
  });

  it('rejects a component named like a pack component inside its own tree, naming both', async () => {
    const doc = loadFixture();
    doc.components['comp_team_block'] = {
      ...(doc.components['comp_team_block'] as ComponentDef),
      name: 'Heading',
    };
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_NAME_COLLISION');
    expect(error.message).toContain('local component Heading');
    expect(error.message).toContain('@linkly/ui-kit/Heading');
    expect(error.nodeId).toBe('tb_heading');
  });

  it('rejects two components whose names differ only in case', async () => {
    const doc = loadFixture();
    doc.components['comp_lower'] = {
      id: 'comp_lower',
      name: 'Usercard',
      root: 'lc_root',
      props: [],
    };
    doc.nodes['lc_root'] = { ...nodeOf(doc, 'uc_role'), id: 'lc_root' };
    doc.nodes['n_lower'] = { ...nodeOf(doc, 'n_card_default'), id: 'n_lower' };
    (doc.nodes['n_lower'] as CanvasNode).component = { source: 'local', id: 'comp_lower' };
    nodeOf(doc, 'n_root').children.push('n_lower');
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_NAME_COLLISION');
    expect(error.message).toContain('UserCard');
    expect(error.message).toContain('Usercard');
    expect(error.nodeId).toBe('n_lower');
  });

  it('rejects a prop name isValidPropName refuses (a damaged document)', async () => {
    const doc = loadFixture();
    doc.components['comp_user_card'] = {
      ...userCard(doc),
      props: [{ name: 'toString', target: { node: 'uc_name', field: 'text' } }],
    };
    const error = await failure(doc);
    expect(error.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(error.message).toContain('prop toString');
    expect(error.nodeId).toBe('uc_name');
  });

  it('rejects an exposed size', async () => {
    const sized = loadFixture();
    sized.components['comp_user_card'] = {
      ...userCard(sized),
      props: [{ name: 'w', target: { node: 'uc_root', field: 'style.width' } }],
    };
    const size = await failure(sized);
    expect(size.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(size.nodeId).toBe('uc_root');
  });

  it('rejects a token override of a numeric style, and a token that does not exist', async () => {
    const sized = loadFixture();
    nodeOf(sized, 'n_card_text').props = { nameSize: { token: 'color.brand' } };
    const numeric = await failure(sized);
    expect(numeric.code).toBe('UNSUPPORTED_IN_COMPONENT');
    expect(numeric.nodeId).toBe('n_card_text');

    const missing = loadFixture();
    nodeOf(missing, 'n_card_text').props = { background: { token: 'color.gone' } };
    const gone = await failure(missing);
    expect(gone.code).toBe('STYLE_ERROR');
    expect(gone.message).toContain('color.gone');
  });

  it('leaves out an override the canvas ignores (a number as text), without an error', async () => {
    const doc = loadFixture();
    nodeOf(doc, 'n_card_text').props = { name: 5, role: '디자이너' };
    const view = contentOf(await generate(doc), VIEW);
    expect(view).toContain('<UserCard role="디자이너" />');
    expect(view).not.toContain('name={5}');
  });

  it('keeps COMPONENT_CYCLE for components that contain each other', async () => {
    const doc = loadFixture();
    // UserCard → TeamBlock → UserCard.
    nodeOf(doc, 'uc_root').children = ['uc_name', 'uc_role', 'uc_loop'];
    doc.nodes['uc_loop'] = { ...nodeOf(doc, 'n_team'), id: 'uc_loop', props: {} };
    const error = await failure(doc);
    expect(error.code).toBe('COMPONENT_CYCLE');
    expect(['uc_loop', 'tb_leader']).toContain(error.nodeId);
  });

  it('a component with no exposed props gets an empty props interface and no ?? at all', async () => {
    const doc = loadFixture();
    doc.components['comp_user_card'] = { ...userCard(doc), props: [] };
    for (const id of ['n_card_text', 'n_card_text_bg', 'n_card_token', 'tb_leader']) {
      nodeOf(doc, id).props = {};
    }
    const project = await generate(doc);
    const card = body(contentOf(project, USER_CARD));
    expect(card).toContain('export interface UserCardProps {}');
    expect(card).not.toContain('??');
    expect(card).not.toContain('style=');
  });
});
