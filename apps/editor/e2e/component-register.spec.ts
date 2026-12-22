import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test';

// "컴포넌트 등록" against the real editor (5173), API (3100) and canvas runtime
// (5174). The source, upload and pack build APIs (T4.4a, not merged yet) and the
// built pack's files are answered through page.route; the built pack is
// e2e/fixtures/project-pack, written by hand.
type DevWindow = Window & {
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklyStore?: { getState: () => { doc: { packs?: object }; undoStack: unknown[] } };
};

const PACK_DIR = fileURLToPath(new URL('./fixtures/project-pack/', import.meta.url));
const FILES: Record<string, string> = {
  'pack.js': readFileSync(`${PACK_DIR}pack.js`, 'utf8'),
  'pack.json': readFileSync(`${PACK_DIR}pack.json`, 'utf8'),
};
const CONTENT_TYPES: Record<string, string> = {
  'pack.js': 'text/javascript',
  'pack.json': 'application/json',
};
const REF = {
  version: '1.0.0-r0123456789ab',
  adapter: '0.1.0',
  sha256: createHash('sha256').update(FILES['pack.js']!, 'utf8').digest('hex'),
};
const JOB_ID = 'project@1.0.0-r0123456789ab';

const BADGE = {
  file: 'src/vendor/acme/src/components/StatusBadge.tsx',
  manifest: {
    name: 'StatusBadge',
    label: '상태 배지',
    category: 'acme',
    importPath: '@/vendor/acme/src/components/StatusBadge',
    props: { text: { type: 'text', default: '진행 중' } },
    style: { target: 'wrapper' },
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
  hidden: [{ prop: 'className', reason: '스타일은 캔버스가 정합니다' }],
};
const acme = (components: unknown[] = [BADGE]) => ({
  name: 'acme',
  files: 3,
  components,
  problems: [],
  dependencies: { clsx: '^2.1.0' },
  warnings: [],
});

interface Api {
  sources: string[];
  results: Record<string, unknown>;
  upload?: [number, unknown];
  /** POST …/pack/builds → [status, body]. */
  build: [number, unknown];
  /** Each GET of the build takes the next one; the last repeats. */
  polls: unknown[];
}

interface Seen {
  method: string;
  path: string;
  body: unknown;
  contentType: string | undefined;
}

/** Answers the source, build and pack file APIs from `api` (changeable meanwhile); returns what it saw. */
async function serveApi(page: Page, api: Api) {
  const seen: Seen[] = [];
  let poll = 0;
  const record = (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const isJson = request.headers()['content-type'] === 'application/json';
    seen.push({
      method: request.method(),
      path,
      body: isJson ? (request.postDataJSON() as unknown) : request.postDataBuffer()?.length,
      contentType: request.headers()['content-type'],
    });
    return { request, path };
  };
  await page.route(
    (url) => /^\/api\/projects\/[^/]+\/(sources|pack)(\/|$)/.test(url.pathname),
    (route) => {
      const { request, path } = record(route);
      const parts = path.split('/');
      // ['', 'api', 'projects', id, 'sources', name?, 'discover'?]
      if (parts[4] === 'pack') {
        return route.fulfill({ status: api.build[0], json: api.build[1] });
      }
      if (parts.length === 5) return route.fulfill({ json: { sources: api.sources } });
      const name = decodeURIComponent(parts[5] ?? '');
      if (parts[6] === 'discover') return route.fulfill({ json: api.results[name] });
      if (request.method() === 'POST' && api.upload !== undefined) {
        return route.fulfill({ status: api.upload[0], json: api.upload[1] });
      }
      return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
    },
  );
  await page.route('**/api/packs/**', (route) => {
    const { path } = record(route);
    if (path === `/api/packs/builds/${encodeURIComponent(JOB_ID)}`) {
      const body = api.polls[Math.min(poll, api.polls.length - 1)];
      poll += 1;
      return route.fulfill({ json: body });
    }
    const parts = path.split('/');
    // ['', 'api', 'packs', id, version, adapter, file]
    const body =
      parts[3] === 'project' && parts[4] === REF.version ? FILES[parts[6] ?? ''] : undefined;
    if (body === undefined) return route.fulfill({ status: 404, body: 'not found' });
    const contentType = CONTENT_TYPES[parts[6]!] ?? 'application/octet-stream';
    return route.fulfill({ status: 200, contentType, body });
  });
  return seen;
}

async function createProject(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/projects', { data: { name: 'register e2e' } });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { id: string }).id;
}

async function openProject(page: Page, projectId: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/?project=${projectId}`);
  await expect
    .poll(() => page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status), {
      timeout: 10_000,
    })
    .toBe('ready');
}

const openDialog = async (page: Page) => {
  await page.getByRole('button', { name: '컴포넌트 등록' }).click();
  const dialog = page.getByRole('dialog', { name: '컴포넌트 등록' });
  await expect(dialog).toBeVisible();
  return dialog;
};
const projectState = (page: Page) =>
  page.evaluate(() => {
    const { doc, undoStack } = (window as DevWindow).__linklyStore!.getState();
    return { packs: doc.packs ?? null, undo: undoStack.length };
  });
const paletteBadge = (page: Page) =>
  page.locator('[data-testid="palette-item"][data-entry-id="project/StatusBadge"]');

test('source → 미리보기 → 202 → two polls → succeeded: preview and clsx, then 등록 puts StatusBadge in the palette; undo takes it out', async ({
  page,
  request,
}) => {
  const seen = await serveApi(page, {
    sources: ['acme'],
    results: { acme: acme() },
    build: [202, { jobId: JOB_ID, state: 'queued' }],
    polls: [
      { state: 'running', log: '' },
      { state: 'succeeded', ref: REF, log: '', dependencies: { clsx: '2.1.1' } },
    ],
  });
  await openProject(page, await createProject(request));
  const dialog = await openDialog(page);

  const group = dialog.getByTestId('register-source');
  await expect(group.locator('summary')).toHaveText('acme · 파일 3개 · 컴포넌트 1개');
  await expect(group.getByText('className — 숨김: 스타일은 캔버스가 정합니다')).toBeVisible();
  await dialog.getByRole('button', { name: '미리보기' }).click();
  await expect(dialog.getByTestId('register-building')).toHaveText('빌드 중…');

  const preview = dialog.getByTestId('register-preview');
  await expect(preview.getByText('clsx 2.1.1')).toBeVisible({ timeout: 10_000 });
  const frame = page.frameLocator('[data-testid="register-preview-frame"]');
  await expect(frame.locator('[data-status-badge]')).toHaveText('진행 중', { timeout: 10_000 });
  expect(seen.filter((r) => r.path.startsWith('/api/packs/builds/'))).toHaveLength(2);
  const post = seen.find((r) => r.method === 'POST');
  expect(post?.body).toEqual({
    components: [
      {
        source: 'acme',
        file: BADGE.file,
        name: 'StatusBadge',
        label: '상태 배지',
        category: 'acme',
        defaultSize: { width: 'hug', height: 'hug' },
        hiddenProps: [],
      },
    ],
  });
  // The preview changed nothing in the project.
  expect(await projectState(page)).toEqual({ packs: null, undo: 0 });
  await expect(paletteBadge(page)).toHaveCount(0);

  await dialog.getByRole('button', { name: '등록' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '컴포넌트 등록' })).toBeFocused();
  // The preview's build was reused: one POST in all.
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'StatusBadge (프로젝트)' })).toBeVisible({
    timeout: 10_000,
  });
  expect(await projectState(page)).toEqual({ packs: { project: REF }, undo: 1 });

  // Put on the page, it draws.
  await paletteBadge(page).focus();
  await page.keyboard.press('Enter');
  const canvasBadge = page
    .frameLocator('[data-testid="canvas-frame"]')
    .locator('[data-status-badge]');
  await expect(canvasBadge).toHaveText('진행 중', { timeout: 5000 });

  // Undo the drop, then the registration: the palette loses StatusBadge.
  await page.locator('body').click({ position: { x: 640, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(canvasBadge).toHaveCount(0, { timeout: 5000 });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(paletteBadge(page)).toHaveCount(0, { timeout: 10_000 });
  expect(await projectState(page)).toEqual({ packs: null, undo: 0 });
});

test('a failed build shows its alert and log; a refused request (400 UNKNOWN_DEPENDENCY) its sentence', async ({
  page,
  request,
}) => {
  const api: Api = {
    sources: ['acme'],
    results: { acme: acme() },
    build: [202, { jobId: JOB_ID, state: 'queued' }],
    polls: [
      {
        state: 'failed',
        error: { code: 'BUNDLE_FAILED', message: 'esbuild exited with code 1' },
        log: '✘ [ERROR] Could not resolve "clsx"',
      },
    ],
  };
  const seen = await serveApi(page, api);
  await openProject(page, await createProject(request));
  const dialog = await openDialog(page);
  await dialog.getByRole('button', { name: '미리보기' }).click();

  const failed = dialog.getByTestId('register-build-failed');
  await expect(failed.getByRole('alert')).toHaveText(
    '팩을 만들지 못했습니다: BUNDLE_FAILED — esbuild exited with code 1',
    { timeout: 10_000 },
  );
  const log = failed.locator('pre');
  await expect(log).toBeHidden();
  await failed.getByText('빌드 로그').click();
  await expect(log).toHaveText('✘ [ERROR] Could not resolve "clsx"');

  api.build = [400, { error: 'UNKNOWN_DEPENDENCY', file: BADGE.file, package: 'clsx' }];
  await dialog.getByRole('button', { name: '등록' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    `${BADGE.file}이(가) 쓰는 clsx가 package.json dependencies에 없습니다`,
  );
  await expect(dialog).toBeVisible();
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(2);
  expect(await projectState(page)).toEqual({ packs: null, undo: 0 });
});

test('no sources: the empty guide; uploading a zip without components shows that source empty', async ({
  page,
  request,
}) => {
  const api: Api = {
    sources: [],
    results: {},
    upload: [
      200,
      {
        ...acme([]),
        name: 'my-lib',
        problems: [{ file: 'src/vendor/my-lib/a.tsx', message: 'export한 컴포넌트가 없습니다' }],
      },
    ],
    build: [500, {}],
    polls: [],
  };
  const seen = await serveApi(page, api);
  const projectId = await createProject(request);
  await openProject(page, projectId);
  const dialog = await openDialog(page);

  const empty = dialog.getByTestId('register-empty');
  await expect(empty).toContainText('올린 소스가 없습니다');
  await expect(empty).toContainText('컴포넌트 소스를 zip으로 올리세요.');
  await expect(dialog.getByTestId('register-block')).toHaveText('등록할 컴포넌트를 고르세요');

  await dialog.getByLabel('zip 파일').setInputFiles({
    name: 'My Lib.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('PK\u0005\u0006'.padEnd(22, '\u0000'), 'latin1'),
  });
  await expect(dialog.getByLabel('소스 이름')).toHaveValue('my-lib');
  await dialog.getByRole('button', { name: '올리기' }).click();

  const group = dialog.getByTestId('register-source');
  await expect(group.getByTestId('register-source-empty')).toContainText(
    '찾은 컴포넌트가 없습니다',
  );
  await expect(group).toContainText('src/vendor/my-lib/a.tsx: export한 컴포넌트가 없습니다');
  await expect(empty).toHaveCount(0);
  const upload = seen.find((r) => r.method === 'POST');
  expect(upload).toMatchObject({
    path: `/api/projects/${projectId}/sources/my-lib`,
    contentType: 'application/zip',
    body: 22,
  });

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
