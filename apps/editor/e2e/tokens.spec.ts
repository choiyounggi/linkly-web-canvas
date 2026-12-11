import { expect, test, type Page } from '@playwright/test';

// Design tokens (T3.4) against the real editor (5173), API (3100) and canvas
// runtime (5174): a color token added on the 토큰 tab, picked as a Frame's
// background, its value changed (the canvas follows), renamed (the node
// follows), a refused delete whose dialog row selects the node, ⌘Z, and the
// code tab's tokens.css. Everything is done through the UI;
// window.__linklyStore (dev builds only) is only read.
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, { style: Record<string, unknown>; children: string[] }>;
  tokens: Record<string, { type: string; value: unknown }>;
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
const canvas = (page: Page) => page.frameLocator('[data-testid="canvas-frame"]');
const background = (page: Page, id: string) =>
  canvas(page)
    .locator(`[data-lc-id="${id}"]`)
    .evaluate((element) => getComputedStyle(element).backgroundColor);
const tokenRow = (page: Page, name: string) =>
  page.locator(`[data-testid="token-row"][data-token="${name}"]`);
const leftTab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: '도구 모음 탭' }).getByRole('tab', { name });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('a color token added, picked as a background, changed, renamed, refused deletion leads to its node, ⌘Z, and tokens.css', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');

  // 토큰 tab: none yet; add color.brand.
  await leftTab(page, '토큰').click();
  await expect(page.getByTestId('tokens-empty')).toContainText('토큰이 없습니다');
  await page.getByTestId('tokens-empty').getByRole('button', { name: '토큰 추가' }).click();
  const form = page.getByRole('form', { name: '토큰 추가' });
  await expect(form.getByLabel('이름')).toHaveValue('color.');
  await form.getByLabel('이름').fill('color.brand');
  await form.getByLabel('값').fill('#2357d9');
  await form.getByRole('button', { name: '추가' }).click();
  await expect(tokenRow(page, 'color.brand')).toContainText('0곳');
  await expect
    .poll(async () => (await docOf(page)).tokens['color.brand'])
    .toEqual({ type: 'color', value: '#2357d9' });

  // A Frame from the palette, its background set to the token in the property panel.
  await leftTab(page, '도구').click();
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByLabel('컴포넌트 검색').fill('Frame');
  const item = page.locator('[data-testid="palette-item"][data-entry-id="frame"]');
  await item.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const frame = rootChildren(await docOf(page))[0]!;
  await expect.poll(() => selected(page)).toEqual([frame]);
  await page.getByRole('button', { name: '배경색 토큰 고르기' }).click();
  await page.getByRole('listbox', { name: '배경색 토큰' }).getByRole('option').click();
  await expect
    .poll(async () => (await docOf(page)).nodes[frame]!.style['background'])
    .toEqual({ token: 'color.brand' });
  await expect.poll(() => background(page, frame)).toBe('rgb(35, 87, 217)');

  // The value changed on the 토큰 tab: the canvas follows.
  await leftTab(page, '토큰').click();
  await expect(tokenRow(page, 'color.brand')).toContainText('1곳');
  // The row a token was just added from stays open.
  await expect(tokenRow(page, 'color.brand').getByRole('button', { expanded: true })).toHaveCount(
    1,
  );
  const value = tokenRow(page, 'color.brand').getByLabel('값', { exact: true });
  await value.fill('#d92357');
  await value.press('Enter');
  await expect.poll(() => background(page, frame)).toBe('rgb(217, 35, 87)');
  await expect(tokenRow(page, 'color.brand').getByLabel('종류')).toBeDisabled();

  // Renamed: the node's reference follows.
  const name = tokenRow(page, 'color.brand').getByLabel('이름');
  await name.fill('color.accent');
  await name.press('Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[frame]!.style['background'])
    .toEqual({ token: 'color.accent' });
  await expect(tokenRow(page, 'color.accent')).toBeVisible();

  // Deleting it is refused: the dialog lists the one place; its row selects the Frame.
  // Escape moves the selection off the Frame first, so the dialog row has something to do.
  await leftTab(page, '레이어').click();
  await page.locator(`[data-testid="layer-row"][data-node-id="${frame}"]`).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).not.toContain(frame);
  await leftTab(page, '토큰').click();
  await tokenRow(page, 'color.accent').getByRole('button', { name: 'color.accent 삭제' }).click();
  const dialog = page.getByTestId('token-delete-dialog');
  await expect(dialog).toContainText('이 토큰을 1곳에서 쓰는 중이라 지울 수 없습니다');
  await expect(dialog.getByTestId('token-delete-override')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: '삭제' })).toHaveCount(0);
  await dialog.getByTestId('token-delete-override').getByRole('button').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => selected(page)).toEqual([frame]);
  expect(Object.keys((await docOf(page)).tokens)).toEqual(['color.accent']);

  // ⌘Z takes the rename back in one step.
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => (await docOf(page)).nodes[frame]!.style['background'])
    .toEqual({ token: 'color.brand' });
  expect((await docOf(page)).tokens).toEqual({
    'color.brand': { type: 'color', value: '#d92357' },
  });
  await expect(tokenRow(page, 'color.brand')).toBeVisible();

  // The code tab: tokens.css declares the variable.
  await page.getByRole('tab', { name: '코드' }).click();
  await page
    .getByTestId('codeview-file')
    .filter({ has: page.getByText('src/design/tokens.css', { exact: true }) })
    .click({ timeout: 30_000 });
  await expect(page.getByTestId('codeview-content')).toContainText('--color-brand: #d92357;');
});
