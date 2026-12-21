import { expect, test, type Page } from '@playwright/test';

// Change sets (T5.1) against the real editor (5173), API (3100, in-memory
// store) and canvas runtime (5174): a Frame added and styled twice, a token
// added (setToken, a structural op), styled once more → the 기록 tab shows three
// sets with the middle one 구조; 묶음 닫기, one more style → four sets.
// Edits go through the UI; window.__linklyStore (dev builds only) is only read.
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, { style: Record<string, unknown>; children: string[] }>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklySelectionStore?: { getState: () => { selected: readonly string[] } };
};

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const selected = (page: Page) =>
  page.evaluate(() => [
    ...((window as DevWindow).__linklySelectionStore?.getState().selected ?? []),
  ]);
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const leftTab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: '도구 모음 탭' }).getByRole('tab', { name });
const rows = (page: Page) => page.getByTestId('changeset-row');
const closeButton = (page: Page) => page.getByRole('button', { name: '묶음 닫기' });

/** Sets the selected node's width in the inspector and waits for the document to have it. */
async function setWidth(page: Page, frame: string, width: number) {
  const input = page.locator('[data-testid="inspector-field"][data-field="style.width"] input');
  await input.fill(String(width));
  await input.press('Enter');
  await expect.poll(async () => (await docOf(page)).nodes[frame]!.style['width']).toBe(width);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('style ×2, a token, style → three sets (the middle 구조); 묶음 닫기 and one more style → four', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');

  // A new project: the 기록 tab has no sets yet, and nothing to close.
  await leftTab(page, '기록').click();
  await expect(page.getByTestId('changesets-empty')).toHaveText('아직 변경 묶음이 없습니다');
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('history-empty')).toHaveCount(0);

  // A Frame from the palette, then its width twice: one edit set.
  await leftTab(page, '도구').click();
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByLabel('컴포넌트 검색').fill('Frame');
  const item = page.locator('[data-testid="palette-item"][data-entry-id="frame"]');
  await item.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const frame = rootChildren(await docOf(page))[0]!;
  await expect.poll(() => selected(page)).toEqual([frame]);
  await setWidth(page, frame, 200);
  await setWidth(page, frame, 240);

  // A token (setToken): a set of its own.
  await leftTab(page, '토큰').click();
  await page.getByTestId('tokens-empty').getByRole('button', { name: '토큰 추가' }).click();
  const form = page.getByRole('form', { name: '토큰 추가' });
  await form.getByLabel('이름').fill('color.brand');
  await form.getByLabel('값').fill('#2357d9');
  await form.getByRole('button', { name: '추가' }).click();
  await expect(page.locator('[data-testid="token-row"][data-token="color.brand"]')).toBeVisible();

  // One more width: a new edit set after the structural one.
  await setWidth(page, frame, 260);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');

  await leftTab(page, '기록').click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toHaveAttribute('data-kind', 'edit');
  await expect(rows(page).nth(0)).toContainText('진행 중');
  await expect(rows(page).nth(0)).toContainText('op 1개 · 노드 1');
  await expect(rows(page).nth(1)).toHaveAttribute('data-kind', 'structural');
  await expect(rows(page).nth(1)).toContainText('구조');
  await expect(rows(page).nth(1)).toContainText('op 1개 · 토큰 1');
  await expect(rows(page).nth(2)).toHaveAttribute('data-kind', 'edit');
  await expect(rows(page).nth(2)).toContainText('op 3개 · 노드 1');
  await expect(rows(page).nth(2)).not.toContainText('진행 중');

  // 묶음 닫기: the newest set is closed and the button goes inert.
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'false');
  await closeButton(page).click();
  await expect(rows(page).nth(0)).not.toContainText('진행 중');
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true');

  // One more width, with the tab open: it is read again after the save.
  await setWidth(page, frame, 280);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText('진행 중');
  await expect(rows(page).nth(1)).not.toContainText('진행 중');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('묶음 닫기 right after an edit saves that edit first: it ends up inside the closed set', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');

  // A Frame and one width: an open set of 2 ops, on the server.
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByLabel('컴포넌트 검색').fill('Frame');
  await page.locator('[data-testid="palette-item"][data-entry-id="frame"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const frame = rootChildren(await docOf(page))[0]!;
  await expect.poll(() => selected(page)).toEqual([frame]);
  await setWidth(page, frame, 200);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await leftTab(page, '기록').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText('op 2개');

  // One more width, and 묶음 닫기 at once, inside the 1 s before it would be saved.
  await setWidth(page, frame, 240);
  await expect(page.getByTestId('save-status')).toHaveText('저장 중…');
  await closeButton(page).click();

  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText('op 3개');
  await expect(rows(page).nth(0)).not.toContainText('진행 중');
  await expect(closeButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
