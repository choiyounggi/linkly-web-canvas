import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test';

// "팩 추가" against the real editor (5173), API (3100, no Redis) and canvas
// runtime (5174). The adapter list, the build API and the built pack's files
// are answered through page.route; the built pack is test-packs/alpha.
type DevWindow = Window & {
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklyStore?: { getState: () => { doc: { packs?: object }; undoStack: unknown[] } };
};

const TEST_PACKS = fileURLToPath(
  new URL('../../../packages/canvas-runtime/test-packs/', import.meta.url),
);
const FILES: Record<string, string> = {
  'pack.js': readFileSync(`${TEST_PACKS}alpha/pack.js`, 'utf8'),
  'pack.json': readFileSync(`${TEST_PACKS}alpha/pack.json`, 'utf8'),
};
const CONTENT_TYPES: Record<string, string> = {
  'pack.js': 'text/javascript',
  'pack.json': 'application/json',
};
const REF = {
  version: '1.0.0',
  adapter: '1.0.0',
  sha256: createHash('sha256').update(FILES['pack.js']!, 'utf8').digest('hex'),
};
const JOB_ID = 'alpha@1.0.0+1.0.0';
const ADAPTERS = {
  adapters: [
    { id: 'alpha', adapterVersion: '1.0.0', version: '1.0.0', components: 1, label: 'Alpha' },
  ],
};

interface BuildApi {
  /** POST /api/packs/builds → [status, body]. */
  post: [number, unknown];
  /** Each GET of the build takes the next one; the last repeats. */
  polls?: unknown[];
}

/** Answers every /api/packs/** request; returns the requests it saw. */
async function servePackApi(page: Page, api: BuildApi) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  let poll = 0;
  await page.route('**/api/packs/**', (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    seen.push({ method: request.method(), path, body: request.postDataJSON() as unknown });
    if (path === '/api/packs/adapters') return route.fulfill({ json: ADAPTERS });
    if (path === '/api/packs/builds' && request.method() === 'POST') {
      return route.fulfill({ status: api.post[0], json: api.post[1] });
    }
    if (path === `/api/packs/builds/${encodeURIComponent(JOB_ID)}`) {
      const polls = api.polls ?? [];
      const body = polls[Math.min(poll, polls.length - 1)];
      poll += 1;
      return route.fulfill({ json: body });
    }
    const parts = path.split('/');
    // ['', 'api', 'packs', id, version, adapter, file]
    const body = parts[3] === 'alpha' && parts[4] === '1.0.0' ? FILES[parts[6] ?? ''] : undefined;
    if (body === undefined) return route.fulfill({ status: 404, body: 'not found' });
    const contentType = CONTENT_TYPES[parts[6]!] ?? 'application/octet-stream';
    return route.fulfill({ status: 200, contentType, body });
  });
  return seen;
}

async function createProject(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/projects', { data: { name: 'packs-add e2e' } });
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

const alphaRow = (page: Page) => page.locator('[data-testid="pack-add-row"][data-pack-id="alpha"]');
const alphaCard = (page: Page) =>
  page.locator('[data-testid="palette-item"][data-entry-id="alpha/AlphaCard"]');
const storedPacks = async (request: APIRequestContext, id: string) => {
  const res = await request.get(`/api/projects/${id}`);
  return ((await res.json()) as { document: { packs?: object } }).document.packs ?? null;
};

test('추가 → 202 → two polls → succeeded: AlphaCard in the palette, saved, and undo takes it out', async ({
  page,
  request,
}) => {
  const seen = await servePackApi(page, {
    post: [202, { jobId: JOB_ID, state: 'queued' }],
    polls: [
      { state: 'queued', log: '' },
      { state: 'running', log: '' },
      { state: 'succeeded', ref: REF, log: '' },
    ],
  });
  const projectId = await createProject(request);
  await openProject(page, projectId);
  await expect(alphaCard(page)).toHaveCount(0);

  await page.getByRole('button', { name: '팩 추가' }).click();
  await expect(alphaRow(page)).toContainText('Alpha 1.0.0 · 컴포넌트 1개');
  await alphaRow(page).getByRole('button', { name: '추가' }).click();
  await expect(alphaRow(page).getByRole('button', { name: '빌드 중…' })).toBeDisabled();

  await expect(alphaCard(page)).toBeVisible({ timeout: 10_000 });
  await expect(alphaRow(page).getByRole('button', { name: '추가됨' })).toBeDisabled();
  expect(seen.filter((r) => r.path.startsWith('/api/packs/builds/'))).toHaveLength(3);
  expect(seen.find((r) => r.method === 'POST')?.body).toEqual({ adapter: 'alpha' });
  // Autosaved like any edit.
  await expect
    .poll(() => storedPacks(request, projectId), { timeout: 10_000 })
    .toEqual({
      alpha: REF,
    });

  await page.locator('body').click({ position: { x: 640, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(alphaCard(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(alphaRow(page).getByRole('button', { name: '추가' })).toBeEnabled();
  await expect.poll(() => storedPacks(request, projectId), { timeout: 10_000 }).toBeNull();
});

test('a failed build (INSTALL_FAILED) shows the alert under the row and 추가 again', async ({
  page,
  request,
}) => {
  await servePackApi(page, {
    post: [202, { jobId: JOB_ID, state: 'queued' }],
    polls: [
      { state: 'running', log: '' },
      {
        state: 'failed',
        error: { code: 'INSTALL_FAILED', message: 'npm install exited with code 1' },
        log: 'npm error 404',
      },
    ],
  });
  await openProject(page, await createProject(request));
  await page.getByRole('button', { name: '팩 추가' }).click();
  await alphaRow(page).getByRole('button', { name: '추가' }).click();

  await expect(alphaRow(page).getByRole('alert')).toHaveText(
    '팩을 만들지 못했습니다: INSTALL_FAILED — npm install exited with code 1',
    { timeout: 10_000 },
  );
  await expect(alphaRow(page).getByRole('button', { name: '추가' })).toBeEnabled();
  await expect(alphaCard(page)).toHaveCount(0);
});

test('503 PACK_BUILDS_DISABLED: the builds-off alert, and no op is sent', async ({
  page,
  request,
}) => {
  const seen = await servePackApi(page, { post: [503, { error: 'PACK_BUILDS_DISABLED' }] });
  const projectId = await createProject(request);
  await openProject(page, projectId);
  await page.getByRole('button', { name: '팩 추가' }).click();
  await alphaRow(page).getByRole('button', { name: '추가' }).click();

  await expect(page.getByTestId('pack-builds-disabled')).toHaveText(
    '이 서버는 팩 빌드가 꺼져 있습니다(REDIS_URL 없음)',
  );
  await expect(alphaRow(page).getByRole('button', { name: '추가' })).toBeEnabled();
  const state = await page.evaluate(() => {
    const { doc, undoStack } = (window as DevWindow).__linklyStore!.getState();
    return { packs: doc.packs ?? null, undo: undoStack.length };
  });
  expect(state).toEqual({ packs: null, undo: 0 });
  // Nothing polled, no pack file asked for, nothing saved. (The list may be asked
  // twice: React StrictMode runs the panel's effect twice in development.)
  expect(
    seen.filter((r) => r.path !== '/api/packs/adapters').map((r) => `${r.method} ${r.path}`),
  ).toEqual(['POST /api/packs/builds']);
  expect(await storedPacks(request, projectId)).toBeNull();
});
