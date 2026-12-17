import { expect, test, type Page } from '@playwright/test';

// Breakpoint layouts (T3.5) against the real editor (5173), API (3100) and
// canvas runtime (5174). Everything is done through the UI; window.__linklyStore
// (dev builds only) is only read, to check the document.
interface Node {
  id: string;
  layout: Record<string, unknown>;
  responsiveLayout?: Record<string, Record<string, unknown>>;
  style: Record<string, unknown>;
  responsive?: Record<string, Record<string, unknown>>;
  children: string[];
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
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
const drawn = (page: Page, id: string) =>
  page.frameLocator('[data-testid="canvas-frame"]').locator(`[data-lc-id="${id}"]`);
const flexDirection = (page: Page, id: string) =>
  drawn(page, id).evaluate((element) => getComputedStyle(element).flexDirection);
const breakpoint = (page: Page, name: 'Desktop' | 'Tablet' | 'Mobile') =>
  page.getByRole('radio', { name }).click();

async function openReady(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Inserts palette item `entryId` with Enter (into the selected container) and returns its id. */
async function insert(page: Page, entryId: string, search?: string): Promise<string> {
  const before = new Set(Object.keys((await docOf(page)).nodes));
  if (search !== undefined) await page.getByLabel('컴포넌트 검색').fill(search);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
  await item.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Object.keys((await docOf(page)).nodes).length)
    .toBe(before.size + 1);
  return Object.keys((await docOf(page)).nodes).find((id) => !before.has(id))!;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('Mobile turns a row stack into a column: canvas, code, and back with 기본값으로', async ({
  page,
}) => {
  await openReady(page);

  // A row stack holding two Buttons.
  const stack = await insert(page, 'stack');
  await expect(page.getByTestId('inspector-node-label')).toHaveText('Stack');
  await field(page, 'layout.direction').locator('select').selectOption('row');
  await expect.poll(async () => (await docOf(page)).nodes[stack]!.layout['direction']).toBe('row');
  const selectStack = async () => {
    await page.getByRole('tab', { name: '레이어' }).click();
    await page.locator(`[data-testid="layer-row"][data-node-id="${stack}"]`).click();
    await expect(page.getByTestId('inspector-node-label')).toHaveText('Stack');
    await page.getByRole('tab', { name: '도구' }).click();
  };
  await insert(page, '@linkly/ui-kit/Button', 'Button');
  await selectStack();
  await insert(page, '@linkly/ui-kit/Button');
  await selectStack();
  expect((await docOf(page)).nodes[stack]!.children).toHaveLength(2);
  expect(rootChildren(await docOf(page))).toEqual([stack]);
  await expect.poll(() => flexDirection(page, stack)).toBe('row');

  // Mobile: 방향 → 세로 goes to the mobile layer only.
  await breakpoint(page, 'Mobile');
  await expect(field(page, 'layout.direction').getByTestId('override-note')).toHaveCount(0);
  await field(page, 'layout.direction').locator('select').selectOption('column');
  await expect
    .poll(async () => (await docOf(page)).nodes[stack]!.responsiveLayout?.['mobile']?.['direction'])
    .toBe('column');
  expect((await docOf(page)).nodes[stack]!.layout['direction']).toBe('row');
  await expect(field(page, 'layout.direction').getByTestId('override-note')).toHaveText(
    'Mobile에서 바꿈',
  );
  await expect.poll(() => flexDirection(page, stack)).toBe('column');

  // Desktop draws the row again.
  await breakpoint(page, 'Desktop');
  await expect.poll(() => flexDirection(page, stack)).toBe('row');
  await expect(field(page, 'layout.direction').getByTestId('override-note')).toHaveCount(0);

  // The generated CSS module has the mobile rule.
  await page.getByRole('tab', { name: '코드' }).click();
  const cssFile = page.getByTestId('codeview-file').filter({ hasText: /\.module\.css$/ });
  await cssFile.first().click({ timeout: 30_000 });
  const content = page.getByTestId('codeview-content');
  await expect(content).toHaveAttribute('data-path', /\.module\.css$/);
  await expect(content).toContainText(
    /@media \(max-width: 767px\) \{\s+\.[\w-]+ \{\s+flex-direction: column;/,
  );

  // Back on Mobile, 기본값으로 on 방향 removes the layer: the row is back.
  await page.getByRole('tab', { name: '속성' }).click();
  await breakpoint(page, 'Mobile');
  await expect.poll(() => flexDirection(page, stack)).toBe('column');
  await field(page, 'layout.direction')
    .getByRole('button', { name: /기본값으로/ })
    .click();
  await expect.poll(async () => (await docOf(page)).nodes[stack]!.responsiveLayout).toBeUndefined();
  await expect(field(page, 'layout.direction').getByTestId('override-note')).toHaveCount(0);
  await expect(field(page, 'layout.direction').locator('select')).toHaveValue('row');
  await expect(page.getByTestId('layout-clear-breakpoint')).toHaveCount(0);
  await expect.poll(() => flexDirection(page, stack)).toBe('row');
});

test('Mobile layout 해제 button removes the whole layer', async ({ page }) => {
  await openReady(page);
  const stack = await insert(page, 'stack');
  await breakpoint(page, 'Mobile');
  await field(page, 'layout.mode').locator('select').selectOption('grid');
  await expect
    .poll(async () => (await docOf(page)).nodes[stack]!.responsiveLayout?.['mobile']?.['mode'])
    .toBe('grid');
  await expect(page.getByTestId('layout-clear-breakpoint')).toHaveText('Mobile 레이아웃 해제');
  await page.getByTestId('layout-clear-breakpoint').click();
  await expect.poll(async () => (await docOf(page)).nodes[stack]!.responsiveLayout).toBeUndefined();
  await expect(field(page, 'layout.mode').locator('select')).toHaveValue('stack');
});

test('dragging a node out of its free frame on Mobile warns, and ⌘Z takes the warning away', async ({
  page,
}) => {
  await openReady(page);
  await page.keyboard.press('ControlOrMeta+0');

  // A free Frame (320×200) with a Button inside at 0, 0.
  const frame = await insert(page, 'frame');
  const button = await insert(page, '@linkly/ui-kit/Button', 'Button');
  expect((await docOf(page)).nodes[frame]!.children).toEqual([button]);
  await expect(page.getByTestId('inspector-node-label')).toHaveText('Button');

  await breakpoint(page, 'Mobile');
  await expect(drawn(page, button)).toBeVisible();
  const selectionBox = page.getByTestId('canvas-selection');
  await expect(selectionBox).toHaveCount(1);
  await expect(selectionBox).not.toHaveAttribute('data-outside', /.*/);
  await expect(page.getByTestId('outside-parent-warning')).toHaveCount(0);

  // Drag it 400px to the right: past the frame's right edge.
  const box = (await selectionBox.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y, { steps: 2 });
  await page.mouse.move(x + 400, y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await docOf(page)).nodes[button]!.responsive?.['mobile']?.['x'])
    .toBeGreaterThan(300);
  expect((await docOf(page)).nodes[button]!.style['x']).toBeUndefined();

  const warning = page.getByTestId('outside-parent-warning');
  await expect(warning).toHaveText(
    '부모 프레임 밖으로 나갔습니다. Mobile에서 잘리거나 겹쳐 보일 수 있습니다',
  );
  await expect(warning).toHaveAttribute('role', 'status');
  await expect(selectionBox).toHaveAttribute('data-outside', 'true');

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await docOf(page)).nodes[button]!.responsive).toBeUndefined();
  await expect(warning).toHaveCount(0);
  await expect(selectionBox).not.toHaveAttribute('data-outside', /.*/);
});
