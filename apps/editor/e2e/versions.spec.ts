import { expect, test, type Page } from '@playwright/test';

// Versions (T5.3) against the real editor (5173), API (3100, in-memory store)
// and canvas runtime (5174): making one, viewing it read-only, coming back.
// Edits go through the UI; the window stores (dev builds only) are only read.
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, { style: Record<string, unknown>; children: string[] }>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
  __linklyCanvasStore?: {
    getState: () => { status: string; rects: Record<string, { width: number }> };
  };
  __linklySelectionStore?: { getState: () => { selected: readonly string[] } };
};

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const selected = (page: Page) =>
  page.evaluate(() => [
    ...((window as DevWindow).__linklySelectionStore?.getState().selected ?? []),
  ]);
/** How wide the canvas runtime says it drew the node. */
const drawnWidth = (page: Page, id: string) =>
  page.evaluate(
    (node) => (window as DevWindow).__linklyCanvasStore?.getState().rects[node]?.width ?? null,
    id,
  );
const rows = (page: Page) => page.getByTestId('version-row');

async function setWidth(page: Page, id: string, value: number) {
  const input = page
    .locator('[data-testid="inspector-field"][data-field="style.width"] input')
    .first();
  await input.fill(String(value));
  await input.press('Enter');
  await expect.poll(() => drawnWidth(page, id)).toBe(value);
}

/** Opens the form, types the name and presses 저장. */
async function makeVersion(page: Page, name: string) {
  await page.getByRole('button', { name: '버전 만들기' }).click();
  await page.getByLabel('버전 이름').fill(name);
  await page.getByRole('button', { name: '저장', exact: true }).click();
}

/** A new project with the 기록 tab open. */
async function start(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');
}
const openHistory = (page: Page) =>
  page.getByRole('tablist', { name: '도구 모음 탭' }).getByRole('tab', { name: '기록' }).click();

/** Adds a Frame from the palette; it ends up selected. */
async function addFrame(page: Page): Promise<string> {
  await page.getByLabel('컴포넌트 검색').fill('Frame');
  await page.locator('[data-testid="palette-item"][data-entry-id="frame"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const frame = rootChildren(await docOf(page))[0]!;
  await expect.poll(() => selected(page)).toEqual([frame]);
  return frame;
}

test('a version is shown read-only as it was, and 편집으로 돌아가기 brings the newer document back', async ({
  page,
}) => {
  await start(page);
  const frame = await addFrame(page);
  await setWidth(page, frame, 100);
  await openHistory(page);
  // Not saved yet: 저장 sends the edits first.
  await makeVersion(page, 'v1');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('v1');
  await setWidth(page, frame, 200);

  await page.getByRole('button', { name: 'v1 보기' }).click();
  const banner = page.getByTestId('version-banner');
  await expect(banner).toContainText("버전 'v1' (#");
  await expect(banner).toContainText('보는 중 · 읽기 전용');
  await expect.poll(() => drawnWidth(page, frame)).toBe(100);

  // Select the frame on the canvas itself, so Delete goes to it.
  const overlay = page.getByTestId('canvas-overlay');
  await overlay.click({ position: { x: 20, y: 20 } });
  await expect.poll(() => selected(page)).toEqual([frame]);
  await page.keyboard.press('Delete');
  expect(rootChildren(await docOf(page))).toEqual([frame]);
  expect(await drawnWidth(page, frame)).toBe(100);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');

  await page.getByRole('button', { name: '편집으로 돌아가기' }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => drawnWidth(page, frame)).toBe(200);
  expect(await selected(page)).toEqual([frame]);
  // The same Delete works again once the canvas has the focus.
  await overlay.click({ position: { x: 20, y: 20 } });
  await page.keyboard.press('Delete');
  await expect.poll(async () => rootChildren(await docOf(page))).toEqual([]);
});

test('a name in use is refused next to the input', async ({ page }) => {
  await start(page);
  await openHistory(page);
  await makeVersion(page, 'v1');
  await expect(rows(page)).toHaveCount(1);
  await makeVersion(page, 'v1');
  await expect(page.getByTestId('version-name-error')).toHaveText('같은 이름의 버전이 있습니다');
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByLabel('버전 이름')).toHaveValue('v1');
});

test('a project without versions says so', async ({ page }) => {
  await start(page);
  await openHistory(page);
  await expect(page.getByTestId('versions-empty')).toHaveText('아직 버전이 없습니다');
  await expect(rows(page)).toHaveCount(0);
});
