// "컴포넌트 등록": the rules behind the dialog, without React or requests. The
// shapes of the server's answers are written here again on purpose (the
// editor does not import the server): see the T4.4 API contract.
import type { PaletteEntry as RuntimePaletteEntry } from '@linkly/canvas-runtime/protocol';
import {
  createEmptyDocument,
  createSequentialIdGenerator,
  type CanvasDocument,
  type PackRef,
  type Size,
} from '@linkly/ir';
import { createNodeFromPalette } from '../canvas/createNode';
import { PROJECT_PACK_ID } from '../palette/paletteSource';
import { isRecord, statusText, type Answer } from './buildRequests';

// ---------------------------------------------------------------------------
// Server shapes

/** The part of a component manifest the dialog reads; the rest goes back to the server untouched. */
export interface DetectedManifest {
  name: string;
  label?: string;
  category: string;
  importPath: string;
  /** Prop name → its spec, as the runtime's palette entries carry them. */
  props: Record<string, RuntimePaletteEntry['props'][string]>;
  defaultSize: { width: Size; height: Size };
  canHaveChildren: boolean;
}

export interface DiscoveredComponent {
  /** `src/vendor/<source>/…tsx` */
  file: string;
  manifest: DetectedManifest;
  /** Props discovery left out of `manifest.props`, with why. */
  hidden: { prop: string; reason: string }[];
}

export interface SourceResult {
  name: string;
  files: number;
  components: DiscoveredComponent[];
  problems: { file: string; message: string }[];
  dependencies: Record<string, string>;
  /** What the user should know but need not fix, e.g. another Tailwind major. */
  warnings: string[];
}

const isString = (value: unknown): value is string => typeof value === 'string';

const isSize = (value: unknown): value is Size =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  value === 'hug' ||
  value === 'fill' ||
  (typeof value === 'string' && PERCENT.test(value));

function parseManifest(value: unknown): DetectedManifest | null {
  if (!isRecord(value)) return null;
  const { name, label, category, importPath, props, defaultSize, canHaveChildren } = value;
  if (!isString(name) || !isString(category) || !isString(importPath)) return null;
  if (label !== undefined && !isString(label)) return null;
  if (!isRecord(props) || Object.values(props).some((spec) => !isRecord(spec))) return null;
  if (!isRecord(defaultSize) || !isSize(defaultSize['width']) || !isSize(defaultSize['height'])) {
    return null;
  }
  return {
    name,
    ...(label !== undefined && { label }),
    category,
    importPath,
    props: props as DetectedManifest['props'],
    defaultSize: { width: defaultSize['width'], height: defaultSize['height'] },
    canHaveChildren: canHaveChildren === true,
  };
}

/** `SourceResult` from a discover or upload answer; null when it is not that shape. */
export function parseSourceResult(body: unknown): SourceResult | null {
  if (!isRecord(body) || !isString(body['name']) || typeof body['files'] !== 'number') return null;
  const { components, problems, dependencies, warnings } = body;
  if (!Array.isArray(components) || !Array.isArray(problems)) return null;
  const parsed: DiscoveredComponent[] = [];
  for (const component of components as unknown[]) {
    if (!isRecord(component) || !isString(component['file'])) return null;
    const manifest = parseManifest(component['manifest']);
    const hidden = component['hidden'] ?? [];
    if (manifest === null || !Array.isArray(hidden)) return null;
    const hiddenProps: DiscoveredComponent['hidden'] = [];
    for (const entry of hidden as unknown[]) {
      if (!isRecord(entry) || !isString(entry['prop']) || !isString(entry['reason'])) return null;
      hiddenProps.push({ prop: entry['prop'], reason: entry['reason'] });
    }
    parsed.push({ file: component['file'], manifest, hidden: hiddenProps });
  }
  const parsedProblems: SourceResult['problems'] = [];
  for (const problem of problems as unknown[]) {
    if (!isRecord(problem) || !isString(problem['file']) || !isString(problem['message'])) {
      return null;
    }
    parsedProblems.push({ file: problem['file'], message: problem['message'] });
  }
  return {
    name: body['name'],
    files: body['files'],
    components: parsed,
    problems: parsedProblems,
    dependencies: isRecord(dependencies)
      ? Object.fromEntries(
          Object.entries(dependencies).filter((entry): entry is [string, string] =>
            isString(entry[1]),
          ),
        )
      : {},
    // Only notes to show: a server without them must not make the source unusable.
    warnings: Array.isArray(warnings) ? (warnings as unknown[]).filter(isString) : [],
  };
}

/** The names of `GET /projects/:id/sources`; null when it is not that shape. */
export function parseSourceList(body: unknown): string[] | null {
  if (!isRecord(body) || !Array.isArray(body['sources'])) return null;
  const names = body['sources'] as unknown[];
  return names.every(isString) ? names : null;
}

// ---------------------------------------------------------------------------
// Source names

export const SOURCE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SOURCE_NAME_MAX = 64;
export const SOURCE_NAME_ERROR = '이름은 영문 소문자·숫자·-만 쓸 수 있습니다';

export const isValidSourceName = (name: string): boolean => SOURCE_NAME_PATTERN.test(name);

/**
 * The source name a zip file suggests: without `.zip`, lower case, every
 * character other than a-z, 0-9 and - made a -, no leading -, at most 64
 * characters. It may still break the rule (`---.zip` gives '').
 */
export function sourceNameFromFile(fileName: string): string {
  return fileName
    .replace(/\.zip$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+/, '')
    .slice(0, SOURCE_NAME_MAX);
}

// ---------------------------------------------------------------------------
// Sizes

export const SIZE_ERROR = '숫자, hug, fill, 50% 같은 값을 쓰세요';
const NUMBER = /^\d+(\.\d+)?$/;
const PERCENT = /^\d+(\.\d+)?%$/;

/** A default width or height as typed: px number, hug, fill or N%; null when it is none of them. */
export function parseSize(text: string): Size | null {
  const value = text.trim();
  if (value === 'hug' || value === 'fill') return value;
  if (NUMBER.test(value)) return Number(value);
  if (PERCENT.test(value)) return value as `${number}%`;
  return null;
}

export const sizeText = (size: Size): string => String(size);

// ---------------------------------------------------------------------------
// Rows

/** One discovered component as the dialog edits it. */
export interface RowInput {
  key: string;
  source: string;
  file: string;
  name: string;
  manifest: DetectedManifest;
  hidden: readonly { prop: string; reason: string }[];
  checked: boolean;
  label: string;
  category: string;
  width: string;
  height: string;
  /** Prop of `manifest.props` → shown in the palette and the inspector. */
  exposed: Readonly<Record<string, boolean>>;
}

export const rowKey = (source: string, file: string, name: string): string =>
  JSON.stringify([source, file, name]);

/** The part of the pinned project pack's pack.json the dialog starts from. */
export interface PinnedPack {
  components: readonly {
    manifest: Pick<DetectedManifest, 'name' | 'category' | 'importPath' | 'defaultSize'> & {
      label?: string;
      props: Record<string, unknown>;
    };
  }[];
}

/**
 * The pack data of the pinned `project` pack, when the document pins one and
 * the canvas loaded it; null otherwise.
 */
export function pinnedProjectPack(
  doc: CanvasDocument,
  loadedPackData: readonly { id: string; components: unknown }[],
): PinnedPack | null {
  if (doc.packs === undefined || !Object.hasOwn(doc.packs, PROJECT_PACK_ID)) return null;
  const pack = loadedPackData.find((data) => data.id === PROJECT_PACK_ID);
  return pack === undefined ? null : (pack as unknown as PinnedPack);
}

export const PINNED_LOADING_TEXT = '고정된 프로젝트 팩을 불러오는 중입니다';
export const PINNED_FAILED_TEXT = '고정된 프로젝트 팩을 불러오지 못했습니다';

/**
 * Why nothing can be built or registered yet because of the pinned project
 * pack, or null: the document pins one but the canvas has not loaded its
 * pack.json (still loading, or failed). Without it the rows cannot tell which
 * components the document uses.
 */
export function pinnedPackBlock(
  doc: CanvasDocument,
  canvasPacks: Readonly<Record<string, { state: string }>>,
  loadedPackData: readonly { id: string }[],
): string | null {
  if (doc.packs === undefined || !Object.hasOwn(doc.packs, PROJECT_PACK_ID)) return null;
  if (loadedPackData.some((data) => data.id === PROJECT_PACK_ID)) return null;
  return canvasPacks[PROJECT_PACK_ID]?.state === 'failed'
    ? PINNED_FAILED_TEXT
    : PINNED_LOADING_TEXT;
}

const findPinned = (pinned: PinnedPack, manifest: DetectedManifest) =>
  pinned.components.find(
    (component) =>
      component.manifest.importPath === manifest.importPath &&
      component.manifest.name === manifest.name,
  )?.manifest;

/**
 * The rows of one source as the dialog first shows them. With a pinned
 * project pack: only the components in it are checked, with its label,
 * category and size, and a prop it left out is not exposed. Without one:
 * every component checked, as discovered.
 */
export function initialRows(source: SourceResult, pinned: PinnedPack | null): RowInput[] {
  return source.components.map(({ file, manifest, hidden }) => {
    const inPack = pinned === null ? undefined : findPinned(pinned, manifest);
    const start = inPack ?? manifest;
    return {
      key: rowKey(source.name, file, manifest.name),
      source: source.name,
      file,
      name: manifest.name,
      manifest,
      hidden,
      checked: pinned === null || inPack !== undefined,
      label: start.label ?? '',
      category: start.category,
      width: sizeText(start.defaultSize.width),
      height: sizeText(start.defaultSize.height),
      exposed: Object.fromEntries(
        Object.keys(manifest.props).map((prop) => [
          prop,
          inPack === undefined || Object.hasOwn(inPack.props, prop),
        ]),
      ),
    };
  });
}

export const CATEGORY_ERROR = '분류를 쓰세요';

/** What is wrong with each field of a row; {} when nothing is. */
export function rowErrors(row: RowInput): { category?: string; width?: string; height?: string } {
  return {
    ...(row.category.trim() === '' && { category: CATEGORY_ERROR }),
    ...(parseSize(row.width) === null && { width: SIZE_ERROR }),
    ...(parseSize(row.height) === null && { height: SIZE_ERROR }),
  };
}

// ---------------------------------------------------------------------------
// In use

/**
 * Pack component name → how many nodes of the document use it from the
 * `project` pack: every page and every local component's tree (all live in
 * `doc.nodes`).
 */
export function projectUsageCounts(doc: CanvasDocument): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const node of Object.values(doc.nodes)) {
    const ref = node.component;
    if (ref?.source !== 'pack' || ref.pack !== PROJECT_PACK_ID) continue;
    counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
  }
  return counts;
}

/**
 * How many nodes use the pinned pack's component this row stands for; 0 when
 * the row is not in the pinned pack. Such a row cannot be unchecked.
 */
export function rowUsage(
  row: RowInput,
  pinned: PinnedPack | null,
  usages: ReadonlyMap<string, number>,
): number {
  if (pinned === null || findPinned(pinned, row.manifest) === undefined) return 0;
  return usages.get(row.name) ?? 0;
}

export const NOTHING_CHECKED = '등록할 컴포넌트를 고르세요';
export const FIX_FIELDS = '빨간 글씨로 표시한 칸을 고치세요';
export const missingInUseText = (name: string): string =>
  `사용 중인 ${name}이(가) 올린 소스에 없습니다`;

/**
 * Why 미리보기 and 등록 cannot run yet, or null when they can: no row
 * checked, a checked row with a bad field, or a pinned component the
 * document uses that no source has any more (registering would drop it).
 */
export function submitBlock(
  rows: readonly RowInput[],
  pinned: PinnedPack | null,
  usages: ReadonlyMap<string, number>,
): string | null {
  if (pinned !== null) {
    for (const { manifest } of pinned.components) {
      if ((usages.get(manifest.name) ?? 0) === 0) continue;
      const found = rows.some(
        (row) => row.manifest.importPath === manifest.importPath && row.name === manifest.name,
      );
      if (!found) return missingInUseText(manifest.name);
    }
  }
  const checked = rows.filter((row) => row.checked);
  if (checked.length === 0) return NOTHING_CHECKED;
  if (checked.some((row) => Object.keys(rowErrors(row)).length > 0)) return FIX_FIELDS;
  return null;
}

// ---------------------------------------------------------------------------
// Build request

export interface BuildRequestComponent {
  source: string;
  file: string;
  name: string;
  label?: string;
  category: string;
  defaultSize: { width: Size; height: Size };
  hiddenProps: string[];
}

export interface BuildRequestBody {
  components: BuildRequestComponent[];
}

/**
 * The body of `POST /projects/:id/pack/builds`: the checked rows, a blank
 * label left out, and every prop not exposed in `hiddenProps`. Call it only
 * when submitBlock is null (a bad size is sent as 'hug').
 */
export function buildRequestBody(rows: readonly RowInput[]): BuildRequestBody {
  return {
    components: rows
      .filter((row) => row.checked)
      .map((row) => {
        const label = row.label.trim();
        return {
          source: row.source,
          file: row.file,
          name: row.name,
          ...(label !== '' && { label }),
          category: row.category.trim(),
          defaultSize: {
            width: parseSize(row.width) ?? 'hug',
            height: parseSize(row.height) ?? 'hug',
          },
          hiddenProps: Object.keys(row.manifest.props).filter(
            (prop) => row.exposed[prop] === false,
          ),
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Preview

/**
 * The throwaway document the preview draws: one page, one instance of every
 * requested component in a column, each with its manifest's default props
 * (exposed ones only) and its default size, and only the `project` pack pinned.
 */
export function previewDocument(
  rows: readonly RowInput[],
  body: BuildRequestBody,
  ref: PackRef,
): CanvasDocument {
  const newId = createSequentialIdGenerator();
  const doc = createEmptyDocument({ idGenerator: newId });
  const page = Object.values(doc.pages)[0] as CanvasDocument['pages'][string];
  const root = doc.nodes[page.root] as CanvasDocument['nodes'][string];
  root.layout = {
    mode: 'stack',
    direction: 'column',
    gap: 16,
    align: 'start',
    justify: 'start',
    wrap: false,
  };
  root.style = { paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16 };
  for (const component of body.components) {
    const row = rows.find(
      (candidate) =>
        candidate.checked &&
        candidate.source === component.source &&
        candidate.file === component.file &&
        candidate.name === component.name,
    );
    if (row === undefined) continue;
    const props = Object.fromEntries(
      Object.entries(row.manifest.props).filter(([prop]) => !component.hiddenProps.includes(prop)),
    );
    const node = createNodeFromPalette(
      {
        type: 'pack',
        entry: {
          pack: PROJECT_PACK_ID,
          name: component.name,
          category: component.category,
          defaultSize: component.defaultSize,
          canHaveChildren: row.manifest.canHaveChildren,
          props,
        },
      },
      newId('n'),
    );
    doc.nodes[node.id] = node;
    root.children.push(node.id);
  }
  doc.packs = { [PROJECT_PACK_ID]: ref };
  return doc;
}

/** "clsx 2.1.1" lines of a build's exact dependencies, by name. */
export const dependencyLines = (dependencies: Readonly<Record<string, string>>): string[] =>
  Object.entries(dependencies)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, version]) => `${name} ${version}`);

export const NO_DEPENDENCIES = '외부 패키지 없음';

// ---------------------------------------------------------------------------
// Error sentences

export const UPLOAD_TIMEOUT_MS = 120_000;

const errorCode = (body: unknown): string | undefined =>
  isRecord(body) && isString(body['error']) ? body['error'] : undefined;
const field = (body: unknown, name: string): string =>
  isRecord(body) && isString(body[name]) ? body[name] : '';

/** Why an upload failed, as the user reads it. */
export function uploadErrorText(answer: Answer): string {
  switch (errorCode(answer.body)) {
    case 'INVALID_ZIP':
      return 'zip 파일을 읽지 못했습니다';
    case 'UNSAFE_ZIP_ENTRY':
      return `안전하지 않은 경로가 들어 있습니다: ${field(answer.body, 'entry')}`;
    case 'SOURCE_TOO_LARGE':
      return 'zip이 너무 큽니다';
    case 'INVALID_SOURCE_NAME':
      return SOURCE_NAME_ERROR;
  }
  return `올리지 못했습니다(${statusText(answer.status)})`;
}

/** UNSUPPORTED_SOURCE_FILE reasons, as the user reads them; an unknown one is shown as sent. */
export const UNSUPPORTED_REASON_TEXT: Readonly<Record<string, string>> = {
  'not-found': '파일 없음',
  'outside-source': '소스 폴더 밖',
  'file-type': '지원하지 않는 파일 형식',
  'css-import': 'CSS @import 미지원',
  'file-name': '파일 이름을 쓸 수 없음(공백 등)',
  'empty-file': '빈 파일',
  'unsupported-specifier': '읽을 수 없는 import 표기',
};

/**
 * Why `POST /projects/:id/pack/builds` refused the request (400, 413), or
 * null when the answer is not one of those codes.
 */
export function buildRequestErrorText(answer: Answer): string | null {
  const body = answer.body;
  switch (errorCode(body)) {
    case 'COMPONENT_NOT_FOUND':
      return `${field(body, 'name')}을(를) ${field(body, 'file')}에서 찾지 못했습니다(소스를 다시 올렸다면 목록을 새로 읽으세요)`;
    case 'DUPLICATE_COMPONENT_NAME':
      return `이름이 같은 컴포넌트가 둘 있습니다: ${field(body, 'name')}`;
    case 'INVALID_HIDDEN_PROP':
      return `${field(body, 'name')}에 ${field(body, 'prop')} prop이 없습니다`;
    case 'UNSUPPORTED_SOURCE_FILE': {
      const reason = field(body, 'reason');
      return `${field(body, 'file')}의 import ${field(body, 'specifier')}를 쓸 수 없습니다(${UNSUPPORTED_REASON_TEXT[reason] ?? reason})`;
    }
    case 'UNKNOWN_DEPENDENCY':
      return `${field(body, 'file')}이(가) 쓰는 ${field(body, 'package')}가 package.json dependencies에 없습니다`;
    case 'PACK_SOURCE_TOO_LARGE':
      return '모은 소스가 너무 큽니다';
    case 'INVALID_REQUEST':
      return `요청이 올바르지 않습니다: ${field(body, 'message')}`;
  }
  return null;
}
