import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test';

// Pinned packs against the real editor (5173), API (3100) and canvas runtime
// (5174). The API has no pack store yet (T4.2), so the pack files come from
// packages/canvas-runtime/test-packs through page.route, and the hashes the
// document pins are computed here from those files.
type DevWindow = Window & {
  __linklyCanvasStore?: { getState: () => { status: string } };
};

interface PackRef {
  version: string;
  adapter: string;
  sha256: string;
  cssSha256?: string;
}

const TEST_PACKS = fileURLToPath(
  new URL('../../../packages/canvas-runtime/test-packs/', import.meta.url),
);
const read = (path: string) => readFileSync(`${TEST_PACKS}${path}`, 'utf8');
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Pack id → file name → contents, as the server would store them. */
const FILES: Record<string, Record<string, string>> = {
  alpha: { 'pack.js': read('alpha/pack.js'), 'pack.json': read('alpha/pack.json') },
  beta: {
    'pack.js': read('beta/pack.js'),
    'pack.css': read('beta/pack.css'),
    'pack.json': read('beta/pack.json'),
  },
};

const PINS: Record<string, PackRef> = {
  alpha: { version: '1.0.0', adapter: '1.0.0', sha256: sha256(FILES['alpha']!['pack.js']!) },
  beta: {
    version: '2.1.0',
    adapter: '1.0.0',
    sha256: sha256(FILES['beta']!['pack.js']!),
    cssSha256: sha256(FILES['beta']!['pack.css']!),
  },
};

const CONTENT_TYPES: Record<string, string> = {
  'pack.js': 'text/javascript',
  'pack.css': 'text/css',
  'pack.json': 'application/json',
};

/**
 * Serves `/api/packs/<id>/<version>/<adapter>/<file>` from FILES; `change`
 * may alter a file's body. Anything else is a 404.
 */
async function servePacks(
  page: Page,
  change: (id: string, file: string, body: string) => string = (_id, _file, body) => body,
) {
  await page.route('**/api/packs/**', (route: Route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    // ['', 'api', 'packs', id, version, adapter, file]
    const id = decodeURIComponent(parts[3] ?? '');
    const file = parts[6] ?? '';
    const pin = PINS[id];
    const body = FILES[id]?.[file];
    if (pin === undefined || body === undefined || parts[4] !== pin.version) {
      return route.fulfill({ status: 404, body: 'not found' });
    }
    return route.fulfill({
      status: 200,
      contentType: CONTENT_TYPES[file] ?? 'application/octet-stream',
      body: change(id, file, body),
    });
  });
}

/** A new project on the API; with `packs`, pinned through one setPack batch (the server validates it). */
async function createProject(request: APIRequestContext, packs?: string[]): Promise<string> {
  const created = await request.post('/api/projects', { data: { name: 'packs e2e' } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  if (packs !== undefined) {
    const appended = await request.post(`/api/projects/${id}/ops`, {
      data: {
        baseVersion: 0,
        clientId: 'e2e-packs',
        batchId: randomUUID(),
        ops: packs.map((pack) => ({ t: 'setPack', id: pack, ref: PINS[pack] })),
        inverses: packs.map((pack) => ({ t: 'setPack', id: pack, ref: null })),
      },
    });
    expect(appended.status()).toBe(200);
  }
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
}

const paletteItem = (page: Page, entryId: string) =>
  page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
const canvasFrame = (page: Page) => page.frameLocator('[data-testid="canvas-frame"]');

test('two pinned packs: both in the palette, and a dropped AlphaCard draws inside its Provider', async ({
  page,
  request,
}) => {
  await servePacks(page);
  await openProject(page, await createProject(request, ['alpha', 'beta']));

  for (const entry of ['alpha/AlphaCard', 'beta/BetaBadge', 'beta/BetaNote']) {
    await expect(paletteItem(page, entry)).toBeVisible({ timeout: 10_000 });
  }
  await expect(paletteItem(page, '@linkly/ui-kit/Button')).toBeVisible();
  await expect(page.getByTestId('pack-alert')).toHaveCount(0);

  // Enter on a palette item puts it on the page (nothing is selected).
  await paletteItem(page, 'alpha/AlphaCard').focus();
  await page.keyboard.press('Enter');
  const card = canvasFrame(page).locator('[data-alpha-provider] [data-alpha-card]');
  await expect(card).toHaveText('알파 카드', { timeout: 5000 });

  await paletteItem(page, 'beta/BetaBadge').focus();
  await page.keyboard.press('Enter');
  const badge = canvasFrame(page).locator('[data-beta-badge]');
  await expect(badge).toHaveText('베타', { timeout: 5000 });
  // pack.css reached the canvas.
  await expect(badge).toHaveCSS('background-color', 'rgb(20, 90, 50)');

  // The code tab generates them: their import and the pinned packs file.
  await page.getByRole('tab', { name: '코드' }).click();
  const content = page.getByTestId('codeview-content');
  await expect(content).toContainText("from 'alpha-lib'", { timeout: 30_000 });
  await expect(content).toContainText('AlphaCard');
  await page.getByRole('button', { name: 'linkly.packs.json' }).click();
  await expect(content).toContainText(PINS['beta']!.cssSha256!);
});

test('a pack whose file differs from its pinned hash is refused with an alert; the other loads', async ({
  page,
  request,
}) => {
  // One character of beta's pack.js changed on the way.
  await servePacks(page, (id, file, body) =>
    id === 'beta' && file === 'pack.js' ? body.replace('BetaBadge', 'BetaBadgf') : body,
  );
  await openProject(page, await createProject(request, ['alpha', 'beta']));

  const alert = page.getByRole('alert').filter({ hasText: '팩 beta' });
  await expect(alert).toHaveText(
    '팩 beta을(를) 불러오지 못했습니다: 파일이 고정된 해시와 다릅니다',
    {
      timeout: 10_000,
    },
  );
  await expect(paletteItem(page, 'alpha/AlphaCard')).toBeVisible();
  await expect(paletteItem(page, 'beta/BetaBadge')).toHaveCount(0);
  await expect(page.getByTestId('pack-alert')).toHaveCount(1);
});

test('a project with no packs asks for no pack file and shows only ui-kit, without alerts', async ({
  page,
  request,
}) => {
  const packRequests: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/packs/')) packRequests.push(req.url());
  });
  await openProject(page, await createProject(request));
  await expect(paletteItem(page, '@linkly/ui-kit/Button')).toBeVisible();
  // Long enough for a sync that would have started on ready or on load.
  await page.waitForTimeout(1500);
  expect(packRequests).toEqual([]);
  const entries = await page
    .locator('[data-testid="palette-item"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-entry-id') ?? ''));
  expect(entries.length).toBeGreaterThan(3);
  expect(
    entries.filter(
      (id) => !id.startsWith('@linkly/ui-kit/') && !['frame', 'stack', 'grid'].includes(id),
    ),
  ).toEqual([]);
  await expect(page.getByTestId('pack-alert')).toHaveCount(0);
});
