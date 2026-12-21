import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test';

// 팩 업그레이드 (T4.8) against the real editor (5173), API (3100) and canvas
// runtime (5174). The adapter list, the build and the pack files are answered
// through page.route: alpha 1.0.0 is test-packs/alpha, 1.1.0 test-packs/alpha2
// (AlphaCard without `title`). Edits go through the UI; window.__linklyStore
// (dev builds only) is only read.
interface Ref {
  version: string;
  adapter: string;
  sha256: string;
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, { props: Record<string, unknown>; children: string[] }>;
  packs?: Record<string, Ref>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklySelectionStore?: { getState: () => { selected: readonly string[] } };
};

const TEST_PACKS = fileURLToPath(
  new URL('../../../packages/canvas-runtime/test-packs/', import.meta.url),
);
const read = (path: string) => readFileSync(`${TEST_PACKS}${path}`, 'utf8');
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Version → file → contents, as the server would store alpha's builds. */
const FILES: Record<string, Record<string, string>> = {
  '1.0.0': { 'pack.js': read('alpha/pack.js'), 'pack.json': read('alpha/pack.json') },
  '1.1.0': { 'pack.js': read('alpha2/pack.js'), 'pack.json': read('alpha2/pack.json') },
};
const refOf = (version: string): Ref => ({
  version,
  adapter: '1.0.0',
  sha256: sha256(FILES[version]!['pack.js']!),
});
const OLD = refOf('1.0.0');
const NEW = refOf('1.1.0');
const CONTENT_TYPES: Record<string, string> = {
  'pack.js': 'text/javascript',
  'pack.json': 'application/json',
};

/** The adapter list says alpha 1.1.0; a build answers at once with the 1.1.0 ref. */
async function servePackApi(page: Page) {
  await page.route('**/api/packs/**', (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/packs/adapters') {
      return route.fulfill({
        json: {
          adapters: [
            {
              id: 'alpha',
              adapterVersion: '1.0.0',
              version: '1.1.0',
              components: 1,
              label: 'Alpha',
            },
          ],
        },
      });
    }
    if (path === '/api/packs/builds' && request.method() === 'POST') {
      return route.fulfill({ json: { state: 'succeeded', ref: NEW, log: '' } });
    }
    // ['', 'api', 'packs', id, version, adapter, file]
    const parts = path.split('/');
    const body = parts[3] === 'alpha' ? FILES[parts[4] ?? '']?.[parts[6] ?? ''] : undefined;
    if (body === undefined) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({
      status: 200,
      contentType: CONTENT_TYPES[parts[6]!] ?? 'application/octet-stream',
      body,
    });
  });
}

/** A new project with alpha pinned at 1.0.0 through one setPack batch (the server validates it). */
async function createProject(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/projects', { data: { name: 'packs-upgrade e2e' } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const appended = await request.post(`/api/projects/${id}/ops`, {
    data: {
      baseVersion: 0,
      clientId: 'e2e-packs-upgrade',
      batchId: randomUUID(),
      ops: [{ t: 'setPack', id: 'alpha', ref: OLD }],
      inverses: [{ t: 'setPack', id: 'alpha', ref: null }],
    },
  });
  expect(appended.status()).toBe(200);
  return id;
}

async function openProject(page: Page, projectId: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/?project=${projectId}`);
  await expect
    .poll(() => page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status), {
      timeout: 10_000,
    })
    .toBe('ready');
  await expect(alphaCardItem(page)).toBeVisible({ timeout: 10_000 });
}

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const alphaCardItem = (page: Page) =>
  page.locator('[data-testid="palette-item"][data-entry-id="alpha/AlphaCard"]');
const alphaRow = (page: Page) => page.locator('[data-testid="pack-add-row"][data-pack-id="alpha"]');
const canvasCard = (page: Page) =>
  page.frameLocator('[data-testid="canvas-frame"]').locator('[data-alpha-card]');
const leftTab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: '도구 모음 탭' }).getByRole('tab', { name });

test('upgrade 1.0.0 → 1.1.0: the card that set title is listed, one 구조 set, and one undo brings it all back', async ({
  page,
  request,
}) => {
  await servePackApi(page);
  const projectId = await createProject(request);
  await openProject(page, projectId);

  // An AlphaCard with title set: the prop 1.1.0 no longer has.
  await alphaCardItem(page).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const card = rootChildren(await docOf(page))[0]!;
  const title = page.locator('[data-testid="inspector-field"][data-field="props.title"] input');
  await title.fill('내 제목');
  await title.press('Enter');
  await expect.poll(async () => (await docOf(page)).nodes[card]!.props['title']).toBe('내 제목');
  await expect(canvasCard(page)).toHaveText('내 제목', { timeout: 5000 });

  await page.getByRole('button', { name: '팩 추가' }).click();
  const upgradeButton = alphaRow(page).getByRole('button', { name: '업그레이드 (1.0.0 → 1.1.0)' });
  await expect(upgradeButton).toBeVisible();
  await upgradeButton.click();

  const dialog = page.getByRole('dialog', { name: '팩 업그레이드' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByTestId('pack-upgrade-versions')).toHaveText('Alpha 1.0.0 → 1.1.0');
  const rows = dialog.getByTestId('pack-upgrade-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('AlphaCard');
  await expect(rows.first()).toContainText('Home');
  await expect(rows.first()).toContainText('속성 title이(가) 없어져 값을 지웁니다');

  await dialog.getByRole('button', { name: '업그레이드' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await docOf(page)).packs?.['alpha']).toEqual(NEW);
  expect((await docOf(page)).nodes[card]!.props).toEqual({});
  await expect(canvasCard(page)).toHaveAttribute('data-alpha-version', '1.1.0', {
    timeout: 10_000,
  });
  await expect(alphaRow(page).getByRole('button', { name: '추가됨' })).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText('저장됨', { timeout: 10_000 });

  await leftTab(page, '기록').click();
  const newest = page.getByTestId('changeset-row').first();
  await expect(newest).toContainText('팩 업그레이드: alpha 1.0.0 → 1.1.0');
  await expect(newest).toHaveAttribute('data-kind', 'structural');
  await expect(newest).toContainText('구조');

  // One undo: the 1.0.0 pin and the title value both come back.
  await page.locator('body').click({ position: { x: 640, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await docOf(page)).packs?.['alpha']).toEqual(OLD);
  expect((await docOf(page)).nodes[card]!.props).toEqual({ title: '내 제목' });
  await expect(canvasCard(page)).toHaveText('내 제목', { timeout: 10_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('no node affected: the dialog says 영향받는 노드가 없습니다, and 취소 pins nothing', async ({
  page,
  request,
}) => {
  await servePackApi(page);
  await openProject(page, await createProject(request));

  await page.getByRole('button', { name: '팩 추가' }).click();
  await alphaRow(page).getByRole('button', { name: '업그레이드 (1.0.0 → 1.1.0)' }).click();
  const dialog = page.getByRole('dialog', { name: '팩 업그레이드' });
  await expect(dialog.getByTestId('pack-upgrade-empty')).toHaveText('영향받는 노드가 없습니다', {
    timeout: 10_000,
  });
  await expect(dialog.getByTestId('pack-upgrade-row')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '업그레이드' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );

  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await docOf(page)).packs?.['alpha']).toEqual(OLD);
  await expect(
    alphaRow(page).getByRole('button', { name: '업그레이드 (1.0.0 → 1.1.0)' }),
  ).toBeFocused();
});
