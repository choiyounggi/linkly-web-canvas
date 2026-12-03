import { expect, test, type Page } from '@playwright/test';

// window.__linklyStore exists only in the dev build (see src/main.tsx); there is
// no UI that makes ops yet, so the tests dispatch through it.
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: { pages: Record<string, { root: string }>; nodes: Record<string, { text?: string }> };
      dispatch: (op: unknown) => { ok: boolean };
    };
  };
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Inserts a text node under the first page's root; returns whether the store took it. */
const insertText = (page: Page, id: string, text: string) =>
  page.evaluate(
    ([nodeId, value]) => {
      const state = (window as DevWindow).__linklyStore?.getState();
      const root = state && Object.values(state.doc.pages)[0]?.root;
      if (!state || !root) return false;
      return state.dispatch({
        t: 'insert',
        parent: root,
        index: 0,
        nodes: [
          {
            id: nodeId,
            kind: 'text',
            props: {},
            layout: { mode: 'none' },
            style: {},
            children: [],
            text: value,
          },
        ],
      }).ok;
    },
    [id, text] as const,
  );

const textOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyStore?.getState().doc.nodes[nodeId]?.text,
    id,
  );

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('saves an edit to the server and loads it again after a reload', async ({ page }) => {
  await page.goto('/');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('저장됨');
  await expect(page).toHaveURL(new RegExp(`\\?project=${UUID}$`));
  const projectUrl = page.url();

  expect(await insertText(page, 'n_e2esaved01', 'saved by e2e')).toBe(true);
  await expect(status).toHaveText('저장 중…');
  await page.waitForTimeout(1500);
  await expect(status).toHaveText('저장됨');

  await page.reload();
  await expect(status).toHaveText('저장됨');
  expect(page.url()).toBe(projectUrl);
  expect(await textOf(page, 'n_e2esaved01')).toBe('saved by e2e');
});

test('makes a new project with a notice when ?project= does not exist', async ({ page }) => {
  const missing = '11111111-2222-4333-8444-555555555555';
  await page.goto(`/?project=${missing}`);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect(page.getByTestId('save-notice')).toContainText('찾지 못해');
  await expect(page).toHaveURL(new RegExp(`\\?project=${UUID}$`));
  expect(page.url()).not.toContain(missing);
});

test('shows the conflict and reloads the server document', async ({ page }) => {
  await page.goto('/');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('저장됨');
  // Another tab saves first: this tab's baseVersion is then out of date.
  const projectUrl = page.url();
  const other = await page.context().newPage();
  await other.goto(projectUrl);
  await expect(other.getByTestId('save-status')).toHaveText('저장됨');
  expect(await insertText(other, 'n_e2eother01', 'from the other tab')).toBe(true);
  await expect(other.getByTestId('save-status')).toHaveText('저장됨', { timeout: 5000 });

  expect(await insertText(page, 'n_e2emine001', 'mine')).toBe(true);
  await expect(status).toHaveText('충돌', { timeout: 5000 });
  await expect(page.getByText('다른 곳에서 바뀌었습니다')).toBeVisible();

  await page.getByRole('button', { name: '다시 불러오기' }).click();
  await expect(status).toHaveText('저장됨');
  expect(await textOf(page, 'n_e2eother01')).toBe('from the other tab');
  expect(await textOf(page, 'n_e2emine001')).toBeUndefined();
});

test('retries while the server cannot be reached and saves once it can', async ({ page }) => {
  await page.goto('/');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('저장됨');
  await page.route('**/api/projects/*/ops', (route) => route.abort('internetdisconnected'));
  expect(await insertText(page, 'n_e2eoffline', 'offline')).toBe(true);
  await expect(status).toHaveText('오프라인 — 재시도 중', { timeout: 5000 });

  await page.unroute('**/api/projects/*/ops');
  await expect(status).toHaveText('저장됨', { timeout: 10_000 });
  await page.reload();
  await expect(status).toHaveText('저장됨');
  expect(await textOf(page, 'n_e2eoffline')).toBe('offline');
});

test('keeps every top bar control on screen in a conflict at 768px', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 800 });
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await page.route('**/api/projects/*/ops', (route) =>
    route.fulfill({ status: 409, json: { error: 'VERSION_CONFLICT', currentVersion: 99 } }),
  );
  expect(await insertText(page, 'n_e2enarrow1', 'narrow')).toBe(true);
  await expect(page.getByTestId('save-status')).toHaveText('충돌', { timeout: 5000 });
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('header button, header [data-testid="save-status"]')]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth)
      .map((element) => element.textContent),
  );
  expect(outside).toEqual([]);
  await expect(page.getByRole('button', { name: '다시 불러오기' })).toBeVisible();
});
