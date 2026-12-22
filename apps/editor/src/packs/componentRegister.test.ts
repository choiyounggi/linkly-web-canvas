import { createEmptyDocument, type CanvasDocument, type CanvasNode } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import {
  buildRequestBody,
  buildRequestErrorText,
  CATEGORY_ERROR,
  dependencyLines,
  FIX_FIELDS,
  initialRows,
  isValidSourceName,
  missingInUseText,
  NOTHING_CHECKED,
  parseSize,
  parseSourceList,
  parseSourceResult,
  PINNED_FAILED_TEXT,
  PINNED_LOADING_TEXT,
  pinnedPackBlock,
  pinnedProjectPack,
  previewDocument,
  projectUsageCounts,
  rowErrors,
  rowUsage,
  SIZE_ERROR,
  SOURCE_NAME_ERROR,
  sourceNameFromFile,
  submitBlock,
  uploadErrorText,
  type PinnedPack,
  type RowInput,
} from './componentRegister';
import { acmeSource, pinnedPack, TEST_REF as REF } from './registerTestData';

const rowsOf = (pinned: PinnedPack | null = null) => initialRows(acmeSource(), pinned);
const badge = (rows: RowInput[]) => rows.find((row) => row.name === 'StatusBadge')!;
const card = (rows: RowInput[]) => rows.find((row) => row.name === 'Card')!;

describe('sourceNameFromFile', () => {
  it('drops .zip, lowers the case and turns other characters into -', () => {
    expect(sourceNameFromFile('My Lib.zip')).toBe('my-lib');
    expect(sourceNameFromFile('Acme_UI.v2.ZIP')).toBe('acme-ui-v2');
    expect(isValidSourceName(sourceNameFromFile('My Lib.zip'))).toBe(true);
  });

  it('gives a name that breaks the rule when nothing is left (---.zip)', () => {
    expect(sourceNameFromFile('---.zip')).toBe('');
    expect(isValidSourceName(sourceNameFromFile('---.zip'))).toBe(false);
    expect(isValidSourceName('-x')).toBe(false);
    expect(isValidSourceName('Acme')).toBe(false);
  });

  it('cuts a long name to 64 characters', () => {
    const name = sourceNameFromFile(`${'a'.repeat(70)}.zip`);
    expect(name).toHaveLength(64);
    expect(isValidSourceName(name)).toBe(true);
    expect(isValidSourceName('a'.repeat(65))).toBe(false);
  });
});

describe('parseSize', () => {
  it('reads px numbers, hug, fill and percentages', () => {
    expect(parseSize('120')).toBe(120);
    expect(parseSize(' 12.5 ')).toBe(12.5);
    expect(parseSize('hug')).toBe('hug');
    expect(parseSize('fill')).toBe('fill');
    expect(parseSize('50%')).toBe('50%');
  });

  it('refuses anything else', () => {
    expect(parseSize('abc')).toBeNull();
    expect(parseSize('-10')).toBeNull();
    expect(parseSize('10px')).toBeNull();
    expect(parseSize('%')).toBeNull();
  });

  it('refuses an empty or blank value', () => {
    expect(parseSize('')).toBeNull();
    expect(parseSize('   ')).toBeNull();
  });
});

describe('initialRows', () => {
  it('without a pinned pack: every component checked, as discovered, every prop exposed', () => {
    const rows = rowsOf();
    expect(rows.map((row) => [row.name, row.checked])).toEqual([
      ['StatusBadge', true],
      ['Card', true],
    ]);
    expect(badge(rows)).toMatchObject({
      source: 'acme',
      label: '상태 배지',
      category: 'acme',
      width: 'hug',
      height: 'hug',
      exposed: { text: true, tone: true, onClick: true },
    });
    expect(card(rows)).toMatchObject({ label: '', width: '240', height: 'hug' });
  });

  it('with a pinned pack: only its components checked, with its values; a prop it left out unexposed', () => {
    const rows = rowsOf(pinnedPack());
    expect(badge(rows)).toMatchObject({
      checked: true,
      label: '배지',
      category: '상태',
      width: '120',
      height: '50%',
      exposed: { text: true, tone: false, onClick: true },
    });
    expect(card(rows)).toMatchObject({ checked: false, category: 'acme', width: '240' });
  });

  it('matches by import path and name: the same name elsewhere is not in the pack', () => {
    const pinned = pinnedPack();
    pinned.components[0]!.manifest.importPath = '@/vendor/other/StatusBadge';
    expect(badge(rowsOf(pinned)).checked).toBe(false);
    expect(initialRows({ ...acmeSource(), components: [] }, pinnedPack())).toEqual([]);
  });
});

describe('pinnedProjectPack', () => {
  const data = [
    { id: 'mui', components: [] },
    { id: 'project', ...pinnedPack() },
  ];
  it('is the loaded pack.json of the pinned project pack', () => {
    const doc = { ...createEmptyDocument(), packs: { project: REF } };
    expect(pinnedProjectPack(doc, data)).toBe(data[1]);
  });

  it('is null when the document pins no project pack, or it is not loaded', () => {
    expect(pinnedProjectPack(createEmptyDocument(), data)).toBeNull();
    expect(pinnedProjectPack({ ...createEmptyDocument(), packs: { project: REF } }, [])).toBeNull();
  });
});

describe('rowErrors and submitBlock', () => {
  it('passes good rows', () => {
    const rows = rowsOf();
    expect(rowErrors(badge(rows))).toEqual({});
    expect(submitBlock(rows, null, new Map())).toBeNull();
  });

  it('flags a blank category and a bad size, and blocks only when the row is checked', () => {
    const rows = rowsOf().map((row) =>
      row.name === 'Card' ? { ...row, category: '  ', width: 'abc', height: '' } : row,
    );
    expect(rowErrors(card(rows))).toEqual({
      category: CATEGORY_ERROR,
      width: SIZE_ERROR,
      height: SIZE_ERROR,
    });
    expect(submitBlock(rows, null, new Map())).toBe(FIX_FIELDS);
    const unchecked = rows.map((row) => (row.name === 'Card' ? { ...row, checked: false } : row));
    expect(submitBlock(unchecked, null, new Map())).toBeNull();
  });

  it('blocks with no row checked, and with no rows at all', () => {
    expect(submitBlock([], null, new Map())).toBe(NOTHING_CHECKED);
    const none = rowsOf().map((row) => ({ ...row, checked: false }));
    expect(submitBlock(none, null, new Map())).toBe(NOTHING_CHECKED);
  });

  it('blocks when a pinned component the document uses is in no source any more', () => {
    const usages = new Map([['StatusBadge', 2]]);
    expect(submitBlock([card(rowsOf())], pinnedPack(), usages)).toBe(
      missingInUseText('StatusBadge'),
    );
    expect(submitBlock(rowsOf(pinnedPack()), pinnedPack(), usages)).toBeNull();
  });
});

describe('projectUsageCounts and rowUsage', () => {
  const instance = (id: string, pack: string, name: string): CanvasNode => ({
    id,
    kind: 'instance',
    component: { source: 'pack', pack, name },
    props: {},
    layout: { mode: 'none' },
    style: {},
    children: [],
  });
  /** One StatusBadge on the page, one inside local component C's tree, and a MUI Button. */
  const usedDoc = (): CanvasDocument => {
    const doc = createEmptyDocument();
    const page = Object.values(doc.pages)[0]!;
    const root = doc.nodes[page.root]!;
    doc.nodes['a'] = instance('a', 'project', 'StatusBadge');
    doc.nodes['m'] = instance('m', 'mui', 'StatusBadge');
    root.children.push('a', 'm');
    doc.nodes['c-root'] = { ...root, id: 'c-root', children: ['b'] };
    doc.nodes['b'] = instance('b', 'project', 'StatusBadge');
    doc.nodes['card'] = instance('card', 'project', 'Card');
    doc.nodes['c-root'].children.push('card');
    doc.components['c'] = { id: 'c', name: 'C', root: 'c-root', props: [] };
    return doc;
  };

  it('counts project pack instances on pages and inside local components', () => {
    expect([...projectUsageCounts(usedDoc())]).toEqual([
      ['StatusBadge', 2],
      ['Card', 1],
    ]);
  });

  it('gives a row its count only when the row is in the pinned pack', () => {
    const usages = projectUsageCounts(usedDoc());
    const rows = rowsOf(pinnedPack());
    expect(rowUsage(badge(rows), pinnedPack(), usages)).toBe(2);
    // Card is used, but the pinned pack has no Card.
    expect(rowUsage(card(rows), pinnedPack(), usages)).toBe(0);
    expect(rowUsage(badge(rows), null, usages)).toBe(0);
  });

  it('is empty for a document without instances', () => {
    expect(projectUsageCounts(createEmptyDocument()).size).toBe(0);
  });
});

describe('buildRequestBody', () => {
  it('sends checked rows with their sizes, hidden props, and a trimmed label', () => {
    const rows = rowsOf().map((row) =>
      row.name === 'StatusBadge'
        ? {
            ...row,
            label: ' 배지 ',
            category: ' 상태 ',
            width: '120',
            height: '50%',
            exposed: { ...row.exposed, onClick: false },
          }
        : row,
    );
    expect(buildRequestBody(rows)).toEqual({
      components: [
        {
          source: 'acme',
          file: 'src/vendor/acme/src/components/StatusBadge.tsx',
          name: 'StatusBadge',
          label: '배지',
          category: '상태',
          defaultSize: { width: 120, height: '50%' },
          hiddenProps: ['onClick'],
        },
        {
          source: 'acme',
          file: 'src/vendor/acme/src/components/Card.tsx',
          name: 'Card',
          category: 'acme',
          defaultSize: { width: 240, height: 'hug' },
          hiddenProps: [],
        },
      ],
    });
  });

  it('leaves out a blank label and every unchecked row', () => {
    const rows = rowsOf().map((row) =>
      row.name === 'Card' ? { ...row, checked: false } : { ...row, label: '   ' },
    );
    const body = buildRequestBody(rows);
    expect(body.components.map((component) => component.name)).toEqual(['StatusBadge']);
    expect(body.components[0]).not.toHaveProperty('label');
  });

  it('is empty with no checked row', () => {
    expect(buildRequestBody(rowsOf().map((row) => ({ ...row, checked: false })))).toEqual({
      components: [],
    });
  });
});

describe('pinnedPackBlock', () => {
  const pinnedDoc = (): CanvasDocument => ({ ...createEmptyDocument(), packs: { project: REF } });

  it('blocks while the pinned project pack loads, and says when it failed', () => {
    expect(pinnedPackBlock(pinnedDoc(), {}, [])).toBe(PINNED_LOADING_TEXT);
    expect(pinnedPackBlock(pinnedDoc(), { project: { state: 'loading' } }, [])).toBe(
      PINNED_LOADING_TEXT,
    );
    expect(pinnedPackBlock(pinnedDoc(), { project: { state: 'failed' } }, [])).toBe(
      PINNED_FAILED_TEXT,
    );
  });

  it('blocks nothing once the pack data is there, or with no project pack pinned', () => {
    const loaded = { project: { state: 'loaded' } };
    expect(pinnedPackBlock(pinnedDoc(), loaded, [{ id: 'project' }])).toBeNull();
    expect(pinnedPackBlock(createEmptyDocument(), {}, [])).toBeNull();
    const otherPack = { ...createEmptyDocument(), packs: { other: REF } };
    expect(pinnedPackBlock(otherPack, {}, [])).toBeNull();
  });
});

describe('previewDocument', () => {
  it('stacks one instance per requested component with exposed defaults and the size, pinning only project', () => {
    const rows = rowsOf().map((row) =>
      row.name === 'StatusBadge' ? { ...row, exposed: { ...row.exposed, tone: false } } : row,
    );
    const doc = previewDocument(rows, buildRequestBody(rows), REF);
    const page = Object.values(doc.pages)[0]!;
    const children = doc.nodes[page.root]!.children.map((id) => doc.nodes[id]!);
    expect(children.map((node) => [node.component, node.props, node.style])).toEqual([
      [
        { source: 'pack', pack: 'project', name: 'StatusBadge' },
        { text: '진행 중' },
        { width: 'hug', height: 'hug' },
      ],
      [{ source: 'pack', pack: 'project', name: 'Card' }, {}, { width: 240, height: 'hug' }],
    ]);
    expect(doc.packs).toEqual({ project: REF });
  });

  it('lays the root out as a top-left column with a 16 px gap and padding', () => {
    const doc = previewDocument(rowsOf(), buildRequestBody(rowsOf()), REF);
    const root = doc.nodes[Object.values(doc.pages)[0]!.root]!;
    expect(root.layout).toEqual({
      mode: 'stack',
      direction: 'column',
      gap: 16,
      align: 'start',
      justify: 'start',
      wrap: false,
    });
    expect(root.style).toEqual({
      paddingTop: 16,
      paddingRight: 16,
      paddingBottom: 16,
      paddingLeft: 16,
    });
  });

  it('draws an empty page for an empty request', () => {
    const doc = previewDocument(rowsOf(), { components: [] }, REF);
    expect(doc.nodes[Object.values(doc.pages)[0]!.root]!.children).toEqual([]);
  });
});

describe('server answers', () => {
  it('reads a SourceResult and the source list', () => {
    expect(parseSourceResult(acmeSource())).toEqual(acmeSource());
    expect(parseSourceList({ sources: ['acme', 'b'] })).toEqual(['acme', 'b']);
    expect(parseSourceList({ sources: [] })).toEqual([]);
  });

  it('keeps the warnings that are text, and has none for an answer without them', () => {
    const older: Record<string, unknown> = { ...acmeSource() };
    delete older['warnings'];
    expect(parseSourceResult(older)?.warnings).toEqual([]);
    expect(parseSourceResult({ ...older, warnings: 'x' })?.warnings).toEqual([]);
    expect(parseSourceResult({ ...older, warnings: ['Tailwind 3', 1] })?.warnings).toEqual([
      'Tailwind 3',
    ]);
  });

  it('refuses other shapes', () => {
    expect(parseSourceResult({ name: 'x' })).toBeNull();
    const broken = acmeSource();
    (broken.components[0]!.manifest as { defaultSize: unknown }).defaultSize = { width: 'big' };
    expect(parseSourceResult(broken)).toBeNull();
    expect(parseSourceList({ sources: [1] })).toBeNull();
    expect(parseSourceList(undefined)).toBeNull();
  });

  it('lists dependencies by name, and none as empty', () => {
    expect(dependencyLines({ zod: '4.0.0', clsx: '2.1.1' })).toEqual(['clsx 2.1.1', 'zod 4.0.0']);
    expect(dependencyLines({})).toEqual([]);
  });
});

describe('error sentences', () => {
  const error = (status: number | null | 'timeout', body?: unknown) => ({
    status,
    ok: false,
    body,
  });

  it('says why an upload failed', () => {
    expect(uploadErrorText(error(400, { error: 'INVALID_ZIP' }))).toBe(
      'zip 파일을 읽지 못했습니다',
    );
    expect(uploadErrorText(error(400, { error: 'UNSAFE_ZIP_ENTRY', entry: '../x' }))).toBe(
      '안전하지 않은 경로가 들어 있습니다: ../x',
    );
    expect(uploadErrorText(error(413, { error: 'SOURCE_TOO_LARGE' }))).toBe('zip이 너무 큽니다');
    expect(uploadErrorText(error(400, { error: 'INVALID_SOURCE_NAME' }))).toBe(SOURCE_NAME_ERROR);
    expect(uploadErrorText(error(404, { error: 'PROJECT_NOT_FOUND' }))).toBe(
      '올리지 못했습니다(404)',
    );
    expect(uploadErrorText(error(null))).toBe('올리지 못했습니다(네트워크 오류)');
    expect(uploadErrorText(error('timeout'))).toBe('올리지 못했습니다(응답 없음)');
  });

  it('says why a build request was refused', () => {
    const cases: [unknown, string][] = [
      [
        { error: 'COMPONENT_NOT_FOUND', source: 'acme', file: 'a.tsx', name: 'A' },
        'A을(를) a.tsx에서 찾지 못했습니다(소스를 다시 올렸다면 목록을 새로 읽으세요)',
      ],
      [{ error: 'DUPLICATE_COMPONENT_NAME', name: 'A' }, '이름이 같은 컴포넌트가 둘 있습니다: A'],
      [{ error: 'INVALID_HIDDEN_PROP', name: 'A', prop: 'x' }, 'A에 x prop이 없습니다'],
      [
        {
          error: 'UNSUPPORTED_SOURCE_FILE',
          file: 'a.tsx',
          specifier: './a.css',
          reason: 'css-import',
        },
        'a.tsx의 import ./a.css를 쓸 수 없습니다(CSS @import 미지원)',
      ],
      [
        {
          error: 'UNSUPPORTED_SOURCE_FILE',
          file: 'a.tsx',
          specifier: '../x',
          reason: 'outside-source',
        },
        'a.tsx의 import ../x를 쓸 수 없습니다(소스 폴더 밖)',
      ],
      [
        {
          error: 'UNSUPPORTED_SOURCE_FILE',
          file: 'a.tsx',
          specifier: './my file',
          reason: 'file-name',
        },
        'a.tsx의 import ./my file를 쓸 수 없습니다(파일 이름을 쓸 수 없음(공백 등))',
      ],
      [
        // A reason this editor does not know yet: shown as the server sent it.
        { error: 'UNSUPPORTED_SOURCE_FILE', file: 'a.tsx', specifier: 'x', reason: 'new-reason' },
        'a.tsx의 import x를 쓸 수 없습니다(new-reason)',
      ],
      [
        { error: 'INVALID_REQUEST', message: 'acme와 beta가 clsx를 다른 범위로 요구합니다' },
        '요청이 올바르지 않습니다: acme와 beta가 clsx를 다른 범위로 요구합니다',
      ],
      [
        { error: 'UNKNOWN_DEPENDENCY', file: 'a.tsx', package: 'clsx' },
        'a.tsx이(가) 쓰는 clsx가 package.json dependencies에 없습니다',
      ],
      [{ error: 'PACK_SOURCE_TOO_LARGE', limit: 'bytes' }, '모은 소스가 너무 큽니다'],
      [
        { error: 'INVALID_REQUEST', message: 'components: too big' },
        '요청이 올바르지 않습니다: components: too big',
      ],
    ];
    for (const [body, text] of cases) expect(buildRequestErrorText(error(400, body))).toBe(text);
  });

  it('has no sentence for an unknown code or no body', () => {
    expect(buildRequestErrorText(error(400, { error: 'SOMETHING_ELSE' }))).toBeNull();
    expect(buildRequestErrorText(error(400))).toBeNull();
  });
});
