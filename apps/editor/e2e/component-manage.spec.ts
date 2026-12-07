import { expect, test, type Page } from '@playwright/test';

// Managing a local component against the real editor (5173), API (3100) and
// canvas runtime (5174): a second instance from the palette, 원본 편집, 노출
// 해제 with its confirmation and ⌘Z, and 컴포넌트 삭제. Everything is done
// through the UI; window.__linklyStore (dev builds only) is only read.
interface Node {
  id: string;
  props: Record<string, unknown>;
  children: string[];
  component?: { source: string; id?: string };
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node>;
  components: Record<string, { id: string; name: string; props: { name: string }[] }>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc; surface: { kind: string; id?: string } } };
  __linklyCanvasStore?: {
    getState: () => {
      status: string;
      rects: Record<string, { x: number; y: number; height: number }>;
    };
  };
};

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const surfaceOf = (page: Page) =>
  page.evaluate(() => ({ ...(window as DevWindow).__linklyStore!.getState().surface }));
const status = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null);
const rectOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyCanvasStore?.getState().rects[nodeId] ?? null,
    id,
  );
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const localInstances = (doc: Doc) =>
  Object.values(doc.nodes).filter((node) => node.component?.source === 'local');

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="layer-row"][data-node-id="${id}"]`);
const extractDialog = (page: Page) => page.getByRole('dialog', { name: '컴포넌트로 만들기' });
const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);
const paletteItem = (page: Page, entryId: string) =>
  page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
const componentPanel = (page: Page) => page.getByTestId('component-panel');

async function openReady(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Presses Enter on palette item `entryId` (found by searching `query`) on the 도구 tab. */
async function insertFromPalette(page: Page, query: string, entryId: string) {
  await page.getByRole('tab', { name: '도구' }).click();
  await page.getByLabel('컴포넌트 검색').fill(query);
  const item = paletteItem(page, entryId);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

/** A Stack holding three Texts, the first edited to "Alice" on the canvas; ends on the 레이어 tab. */
async function buildStackOfTexts(page: Page) {
  await page.keyboard.press('ControlOrMeta+0');
  await insertFromPalette(page, 'Stack', 'stack');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const stack = rootChildren(await docOf(page))[0]!;
  for (let i = 0; i < 3; i++) {
    await insertFromPalette(page, 'Text', '@linkly/ui-kit/Text');
    await expect.poll(async () => (await docOf(page)).nodes[stack]!.children.length).toBe(i + 1);
  }
  const texts = (await docOf(page)).nodes[stack]!.children;

  await expect.poll(() => rectOf(page, texts[0]!)).not.toBeNull();
  const rect = (await rectOf(page, texts[0]!))!;
  const frame = (await page.getByTestId('canvas-frame').boundingBox())!;
  await page.mouse.dblclick(frame.x + rect.x + 5, frame.y + rect.y + rect.height / 2);
  const edit = page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-text-edit]');
  await expect(edit).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Alice');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await docOf(page)).nodes[texts[0]!]!.props['text']).toBe('Alice');

  await page.getByRole('tab', { name: '레이어' }).click();
  return { stack, texts };
}

/** ⌘⌥K on the three texts, named UserRow, the first text exposed; returns the instance id. */
async function extractUserRow(page: Page, texts: string[]) {
  await row(page, texts[0]!).click();
  await row(page, texts[2]!).click({ modifiers: ['Shift'] });
  for (const id of texts) await expect(row(page, id)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await expect(extractDialog(page)).toBeVisible();
  await extractDialog(page).getByRole('textbox', { name: '이름', exact: true }).fill('UserRow');
  const first = extractDialog(page).getByTestId('extract-candidate').first();
  await expect(first).toContainText('Alice');
  await first.getByRole('checkbox').check();
  await extractDialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(extractDialog(page)).toHaveCount(0);
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(1);
  return localInstances(await docOf(page))[0]!.id;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('a second instance from the palette, its override reset by 노출 해제 after a confirmation, and ⌘Z', async ({
  page,
}) => {
  await openReady(page);
  const { texts } = await buildStackOfTexts(page);
  const first = await extractUserRow(page, texts);
  const componentId = Object.keys((await docOf(page)).components)[0]!;

  // 이 프로젝트의 컴포넌트 → UserRow, Enter: a second instance.
  await insertFromPalette(page, 'UserRow', `local:${componentId}`);
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(2);
  const second = localInstances(await docOf(page)).find((node) => node.id !== first)!.id;
  expect((await docOf(page)).nodes[second]!.props).toEqual({});
  await expect(paletteItem(page, `local:${componentId}`)).toContainText('인스턴스 2');

  // Override the exposed value on the second one.
  await page.getByRole('tab', { name: '레이어' }).click();
  await row(page, second).click();
  const input = field(page, 'props.textText').getByRole('textbox');
  await input.fill('Bob');
  await input.press('ControlOrMeta+Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[second]!.props)
    .toEqual({ textText: 'Bob' });

  // 원본 편집 from the instance's section, then 노출 해제 in the 컴포넌트 panel.
  await page.getByRole('button', { name: '원본 편집' }).click();
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'component', id: componentId });
  await expect(componentPanel(page)).toBeVisible();
  await expect(componentPanel(page).getByTestId('component-panel-count')).toHaveText(
    '인스턴스 2곳',
  );
  await componentPanel(page).getByRole('button', { name: 'textText 노출 해제' }).click();
  const confirm = page.getByRole('dialog', { name: 'textText 노출 해제' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('이 값을 덮어쓴 인스턴스 1곳의 값이 원본 값으로 돌아갑니다');
  await expect(confirm.getByTestId('unexpose-override')).toHaveCount(1);
  await expect(confirm.getByTestId('unexpose-override')).toContainText('Bob');
  // Nothing has changed yet.
  expect((await docOf(page)).nodes[second]!.props).toEqual({ textText: 'Bob' });

  await confirm.getByRole('button', { name: '해제' }).click();
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => (await docOf(page)).nodes[second]!.props).toEqual({});
  expect((await docOf(page)).components[componentId]!.props).toEqual([]);

  // One ⌘Z: the exposed value and the override are back.
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => (await docOf(page)).nodes[second]!.props)
    .toEqual({ textText: 'Bob' });
  expect((await docOf(page)).components[componentId]!.props.map((p) => p.name)).toEqual([
    'textText',
  ]);
});

test('a component without instances shows "인스턴스 0", opens with 편집 and is deleted', async ({
  page,
}) => {
  await openReady(page);
  const { texts } = await buildStackOfTexts(page);
  const instance = await extractUserRow(page, texts);
  const componentId = Object.keys((await docOf(page)).components)[0]!;

  // The new instance is selected: Delete removes it, the component stays.
  await expect(row(page, instance)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Delete');
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(0);
  expect(Object.keys((await docOf(page)).components)).toEqual([componentId]);

  await page.getByRole('tab', { name: '도구' }).click();
  await page.getByLabel('컴포넌트 검색').fill('');
  await expect(page.getByRole('region', { name: '이 프로젝트의 컴포넌트' })).toBeVisible();
  await expect(paletteItem(page, `local:${componentId}`)).toHaveText('UserRow인스턴스 0');
  await page.getByRole('button', { name: 'UserRow 편집' }).click();
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'component', id: componentId });

  const remove = componentPanel(page).getByRole('button', { name: '컴포넌트 삭제' });
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect.poll(async () => (await docOf(page)).components).toEqual({});
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'page' });
  await expect(componentPanel(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: '이 프로젝트의 컴포넌트' })).toHaveCount(0);
});

test('opened from the palette, the original is renamed, refuses itself, leaves without a reselect and ⌘Z brings it back', async ({
  page,
}) => {
  await openReady(page);
  const { texts } = await buildStackOfTexts(page);
  const instance = await extractUserRow(page, texts);
  const componentId = Object.keys((await docOf(page)).components)[0]!;
  const entry = `local:${componentId}`;

  // 편집 on the palette item: the original opens with its banner and panel.
  await page.getByRole('tab', { name: '도구' }).click();
  await page.getByLabel('컴포넌트 검색').fill('');
  await page.getByRole('button', { name: 'UserRow 편집' }).click();
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'component', id: componentId });
  await expect(page.getByTestId('surface-banner-text')).toHaveText(
    '컴포넌트 원본 편집 중 · UserRow · 인스턴스 1곳에 반영',
  );
  // Inside its own original the component cannot be inserted.
  await expect(paletteItem(page, entry)).toHaveAttribute('aria-disabled', 'true');

  // Rename in the 컴포넌트 panel: banner and palette follow.
  const name = componentPanel(page).getByRole('textbox', { name: '이름', exact: true });
  await name.fill('Profile');
  await name.press('Enter');
  await expect.poll(async () => (await docOf(page)).components[componentId]!.name).toBe('Profile');
  await expect(page.getByTestId('surface-banner-text')).toHaveText(
    '컴포넌트 원본 편집 중 · Profile · 인스턴스 1곳에 반영',
  );
  await expect(paletteItem(page, entry)).toContainText('Profile');

  // Entered from the palette, not an instance: back on the page nothing is reselected.
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'page' });
  await expect(componentPanel(page)).toHaveCount(0);
  await page.getByRole('tab', { name: '레이어' }).click();
  await expect(row(page, instance)).toBeVisible();
  await expect(row(page, instance)).not.toHaveAttribute('aria-selected', 'true');

  // One ⌘Z undoes the rename where it was made: in the original.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await docOf(page)).components[componentId]!.name).toBe('UserRow');
  await expect.poll(() => surfaceOf(page)).toEqual({ kind: 'component', id: componentId });
  await expect(page.getByTestId('surface-banner-text')).toHaveText(
    '컴포넌트 원본 편집 중 · UserRow · 인스턴스 1곳에 반영',
  );
});
