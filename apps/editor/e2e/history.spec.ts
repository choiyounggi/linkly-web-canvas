import { expect, test, type Page } from '@playwright/test';

// The 기록 panel (T5.2) against the real editor (5173), API (3100, in-memory
// store) and canvas runtime (5174): a set's detail with its code diff, undoing
// one set alone, and the conflict confirmation. Edits go through the UI;
// window.__linklyStore (dev builds only) is only read.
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
const styleOf = async (page: Page, id: string) => (await docOf(page)).nodes[id]!.style;
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const leftTab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: '도구 모음 탭' }).getByRole('tab', { name });
const rows = (page: Page) => page.getByTestId('changeset-row');
const field = (page: Page, name: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="style.${name}"] input`).first();

/** Types a value into the inspector and waits for the document to have it. */
async function setStyle(page: Page, id: string, name: string, typed: string, value: unknown) {
  await field(page, name).fill(typed);
  await field(page, name).press('Enter');
  await expect.poll(async () => (await styleOf(page, id))[name]).toEqual(value);
}

/** 묶음 닫기 on the 기록 tab, once `count` sets are listed. */
async function closeSet(page: Page, count: number) {
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect(rows(page)).toHaveCount(count);
  await expect(rows(page).first()).toContainText('진행 중');
  await page.getByRole('button', { name: '묶음 닫기' }).click();
  await expect(rows(page).first()).not.toContainText('진행 중');
}

/** A new project with one Frame in a closed set, selected, and the 기록 tab open. */
async function startWithFrame(page: Page): Promise<string> {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByLabel('컴포넌트 검색').fill('Frame');
  await page.locator('[data-testid="palette-item"][data-entry-id="frame"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const frame = rootChildren(await docOf(page))[0]!;
  await expect
    .poll(() =>
      page.evaluate(() => [
        ...((window as DevWindow).__linklySelectionStore?.getState().selected ?? []),
      ]),
    )
    .toEqual([frame]);
  await leftTab(page, '기록').click();
  await closeSet(page, 1);
  return frame;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the detail of a set shows its width diff; undoing it brings the width back and keeps the color', async ({
  page,
}) => {
  const frame = await startWithFrame(page);
  const startWidth = (await styleOf(page, frame))['width'];
  await setStyle(page, frame, 'width', '321', 321);
  await closeSet(page, 2);
  await setStyle(page, frame, 'background', '#ff0000', '#ff0000');
  await closeSet(page, 3);
  await expect(page.getByTestId('changeset-day')).toHaveCount(1);

  await rows(page).nth(1).getByRole('button').click();
  const detail = page.getByTestId('changeset-detail');
  await expect(detail.getByTestId('impact-target')).toHaveCount(1);
  const added = detail.locator('[data-kind="add"]').filter({ hasText: 'width' });
  await expect(added.first()).toContainText('321', { timeout: 20_000 });
  await expect(detail.locator('[data-kind="add"]').filter({ hasText: 'ff0000' })).toHaveCount(0);

  // Both sets touched the frame, so the dialog lists the later one.
  await detail.getByRole('button', { name: '이 묶음 되돌리기' }).click();
  const dialog = page.getByRole('dialog', { name: '묶음 되돌리기' });
  await expect(dialog.getByTestId('revert-conflict')).toHaveCount(1);
  expect((await styleOf(page, frame))['width']).toBe(321);
  await dialog.getByRole('button', { name: '그래도 되돌리기' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).first()).toContainText('되돌리기: ');
  await expect(rows(page).first()).not.toContainText('진행 중');
  const after = await styleOf(page, frame);
  expect(after['width']).toEqual(startWidth);
  expect(after['background']).toBe('#ff0000');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');

  // The server has it too.
  await page.reload();
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(async () => await styleOf(page, frame)).toEqual(after);
});

test('two sets on the same node: the later one is listed as a conflict, and 취소 changes nothing', async ({
  page,
}) => {
  const frame = await startWithFrame(page);
  await setStyle(page, frame, 'width', '200', 200);
  await closeSet(page, 2);
  await setStyle(page, frame, 'width', '240', 240);
  await closeSet(page, 3);
  const later = (await rows(page).first().locator('[title]').textContent())!;
  const before = await docOf(page);

  await rows(page).nth(1).getByRole('button').click();
  const revert = page.getByRole('button', { name: '이 묶음 되돌리기' });
  await expect(revert).toHaveAttribute('aria-disabled', 'false');
  await revert.click();
  const dialog = page.getByRole('dialog', { name: '묶음 되돌리기' });
  await expect(dialog.getByTestId('revert-conflict')).toHaveCount(1);
  await expect(dialog.getByTestId('revert-conflict')).toContainText(later);
  await expect(dialog.getByTestId('impact-target')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: '되돌리기', exact: true })).toHaveCount(0);

  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(revert).toBeFocused();
  expect(await docOf(page)).toEqual(before);
  await page.getByRole('button', { name: '← 목록' }).click();
  await expect(rows(page)).toHaveCount(3);
});
