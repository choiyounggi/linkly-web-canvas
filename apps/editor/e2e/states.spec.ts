import { expect, test, type Page } from '@playwright/test';

// State styles (T3.3a) against the real editor (5173), API (3100) and canvas
// runtime (5174). Everything is done through the UI; window.__linklyStore
// (dev builds only) is only read, to check the document.
interface Node {
  id: string;
  style: Record<string, unknown>;
  states?: Record<string, Record<string, unknown>>;
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node & { children: string[] }>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc; interactionState: string | null } };
  __linklyCanvasStore?: { getState: () => { status: string } };
};

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const status = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null);
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;

const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);
const stateTab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: '스타일 상태' }).getByRole('tab', { name });
const drawn = (page: Page, id: string) =>
  page.frameLocator('[data-testid="canvas-frame"]').locator(`[data-lc-id="${id}"]`);
const background = (page: Page, id: string) =>
  drawn(page, id).evaluate((element) => getComputedStyle(element).backgroundColor);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('a hover background: edited on its tab, previewed on the canvas, generated as :hover, blocked on Tablet', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');

  // A Button from the palette; it comes in selected.
  await page.getByLabel('컴포넌트 검색').fill('Button');
  const item = page.locator('[data-testid="palette-item"][data-entry-id="@linkly/ui-kit/Button"]');
  await item.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const id = rootChildren(await docOf(page))[0]!;
  await expect(page.getByTestId('inspector-node-label')).toHaveText('Button');
  await expect(drawn(page, id)).toBeVisible();
  const baseBackground = await background(page, id);

  // 마우스 올림 tab → background #ff0000 goes into states.hover only.
  await expect(stateTab(page, '기본')).toHaveAttribute('aria-selected', 'true');
  await stateTab(page, '마우스 올림').click();
  await expect(stateTab(page, '마우스 올림')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('state-tab-note')).toHaveText('상태 탭은 스타일에만 적용됩니다');
  const input = field(page, 'style.background').locator('input');
  await input.fill('#ff0000');
  await input.press('Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[id]!.states?.['hover']?.['background'])
    .toBe('#ff0000');
  expect((await docOf(page)).nodes[id]!.style['background']).toBeUndefined();
  await expect(field(page, 'style.background').getByTestId('override-note')).toHaveText('덮어씀');

  // The canvas draws the node as hovered.
  await expect(drawn(page, id)).toHaveAttribute('data-lc-force', 'hover');
  await expect.poll(() => background(page, id)).toBe('rgb(255, 0, 0)');

  // The generated CSS module has the :hover rule and nothing canvas-only.
  await page.getByRole('tab', { name: '코드' }).click();
  const cssFile = page.getByTestId('codeview-file').filter({ hasText: /\.module\.css$/ });
  await cssFile.first().click({ timeout: 30_000 });
  const content = page.getByTestId('codeview-content');
  await expect(content).toHaveAttribute('data-path', /\.module\.css$/);
  await expect(content).toContainText(/:hover \{\s+background: #ff0000;/);
  await expect(content).not.toContainText('data-lc-force');

  // Back to 기본: no forced state, the base background again.
  await page.getByRole('tab', { name: '속성' }).click();
  await stateTab(page, '기본').click();
  await expect(drawn(page, id)).not.toHaveAttribute('data-lc-force', /.*/);
  await expect.poll(() => background(page, id)).toBe(baseBackground);
  await expect(page.getByTestId('state-tab-note')).toHaveCount(0);

  // On Tablet the tabs are blocked and say why.
  await stateTab(page, '포커스').click();
  await expect(drawn(page, id)).toHaveAttribute('data-lc-force', 'focus');
  await page.getByRole('radio', { name: 'Tablet' }).click();
  await expect(stateTab(page, '기본')).toHaveAttribute('aria-selected', 'true');
  await expect(stateTab(page, '마우스 올림')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('state-tabs-blocked')).toHaveText(
    '상태 스타일은 Desktop에서 고칩니다',
  );
  await expect(drawn(page, id)).not.toHaveAttribute('data-lc-force', /.*/);
  // Playwright waits for an aria-disabled element to become enabled; force the click through.
  await stateTab(page, '마우스 올림').click({ force: true });
  await expect(stateTab(page, '기본')).toHaveAttribute('aria-selected', 'true');
  expect(
    await page.evaluate(() => (window as DevWindow).__linklyStore!.getState().interactionState),
  ).toBeNull();
});
