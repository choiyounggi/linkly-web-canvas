import { expect, test, type Page } from '@playwright/test';

// Editing a component's original on the canvas (T3.2a) against the real editor
// (5173), API (3100) and canvas runtime (5174). Everything is done through the
// UI; window.__linklyStore (dev builds only) is only read, to check the document.
interface Node {
  id: string;
  kind: string;
  props: Record<string, unknown>;
  children: string[];
  style: Record<string, unknown>;
  component?: { source: string; id?: string };
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node>;
  components: Record<string, { id: string; name: string; root: string }>;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
  __linklyCanvasStore?: {
    getState: () => {
      status: string;
      rects: Record<string, { x: number; y: number; width: number; height: number }>;
    };
  };
};

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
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
const dialog = (page: Page) => page.getByRole('dialog', { name: '컴포넌트로 만들기' });
const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);
const banner = (page: Page) => page.getByTestId('surface-banner');
const drawn = (page: Page, id: string) =>
  page.frameLocator('[data-testid="canvas-frame"]').locator(`[data-lc-id="${id}"]`);

async function openReady(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Presses Enter on palette item `entryId` (found by searching `query`). */
async function insertFromPalette(page: Page, query: string, entryId: string) {
  await page.getByLabel('컴포넌트 검색').fill(query);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

/** The canvas point inside node `id`, `fy` of the way down. */
async function pointIn(page: Page, id: string, fy = 0.5) {
  await expect.poll(() => rectOf(page, id)).not.toBeNull();
  const rect = (await rectOf(page, id))!;
  const frame = (await page.getByTestId('canvas-frame').boundingBox())!;
  return { x: frame.x + rect.x + 5, y: frame.y + rect.y + rect.height * fy };
}

/** Double-clicks text node `id` on the canvas and types `value` over its text. */
async function retype(page: Page, id: string, value: string) {
  const at = await pointIn(page, id);
  await page.mouse.dblclick(at.x, at.y);
  const edit = page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-text-edit]');
  await expect(edit).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

/** A Stack of three Texts, the first "Alice"; the layer tab open. */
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
  await retype(page, texts[0]!, 'Alice');
  await expect.poll(async () => (await docOf(page)).nodes[texts[0]!]!.props['text']).toBe('Alice');
  await page.getByRole('tab', { name: '레이어' }).click();
  return { stack, texts };
}

/** The selected layer row made into a component under its default name; returns the instance. */
async function extractOne(page: Page, id: string) {
  const before = new Set(localInstances(await docOf(page)).map((node) => node.id));
  await row(page, id).click();
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect
    .poll(async () => localInstances(await docOf(page)).filter((n) => !before.has(n.id)).length)
    .toBe(1);
  return localInstances(await docOf(page)).find((node) => !before.has(node.id))!.id;
}

/** Double-clicks node `id` on the canvas. */
async function dblclickOn(page: Page, id: string) {
  const at = await pointIn(page, id);
  await page.mouse.dblclick(at.x, at.y);
}

/** A Stack of three Texts, the first "Alice", made into UserRow with its text exposed. */
async function buildUserRow(page: Page) {
  const { stack, texts } = await buildStackOfTexts(page);
  await row(page, texts[0]!).click();
  await row(page, texts[2]!).click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await dialog(page).getByRole('textbox', { name: '이름', exact: true }).fill('UserRow');
  const first = dialog(page).getByTestId('extract-candidate').first();
  await expect(first).toContainText('Alice');
  await first.getByRole('checkbox').check();
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(1);
  return { stack, instance: localInstances(await docOf(page))[0]!.id };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('edits the original on the canvas: instances follow unless overridden, ⌘Z returns to it, and an exposed node cannot be deleted', async ({
  page,
}) => {
  await openReady(page);
  const { stack, instance: first } = await buildUserRow(page);

  // ⌘D: a second instance right after the first.
  await row(page, first).click();
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(async () => (await docOf(page)).nodes[stack]!.children.length).toBe(2);
  const second = (await docOf(page)).nodes[stack]!.children[1]!;
  expect(localInstances(await docOf(page)).map((node) => node.id)).toEqual([first, second]);

  // The second one overrides the exposed text with "Bob".
  await row(page, second).click();
  const input = field(page, 'props.textText').getByRole('textbox');
  await input.fill('Bob');
  await input.press('ControlOrMeta+Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[second]!.props)
    .toEqual({
      textText: 'Bob',
    });
  await expect(drawn(page, second)).toContainText('Bob');

  // Double-click the first instance on the canvas: its original opens.
  await expect(banner(page)).toHaveCount(0);
  const at = await pointIn(page, first);
  await page.mouse.dblclick(at.x, at.y);
  await expect(banner(page)).toBeVisible();
  await expect(page.getByTestId('surface-banner-text')).toHaveText(
    '컴포넌트 원본 편집 중 · UserRow · 인스턴스 2곳에 반영',
  );
  const doc = await docOf(page);
  const component = Object.values(doc.components)[0]!;
  const [exposed] = doc.nodes[component.root]!.children;
  await expect(page.getByTestId('layers-surface')).toHaveText('UserRow 원본');
  await expect(row(page, exposed!)).toBeVisible();

  // Inside the original, the first Text is its own canvas target: "Carol".
  await retype(page, exposed!, 'Carol');
  await expect.poll(async () => (await docOf(page)).nodes[exposed!]!.props['text']).toBe('Carol');

  // Back to the page from the banner: the first instance follows, the second keeps "Bob".
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(row(page, first)).toHaveAttribute('aria-selected', 'true');
  await expect(drawn(page, first)).toContainText('Carol');
  await expect(drawn(page, first)).not.toContainText('Alice');
  await expect(drawn(page, second)).toContainText('Bob');
  await expect(drawn(page, second)).not.toContainText('Carol');

  // One ⌘Z: back in the original, where the edit was made, with "Alice" again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(banner(page)).toBeVisible();
  await expect.poll(async () => (await docOf(page)).nodes[exposed!]!.props['text']).toBe('Alice');
  await expect(drawn(page, exposed!)).toContainText('Alice');

  // Deleting the exposed Text is refused with a sentence; the document stays as it was.
  const before = await docOf(page);
  const target = await pointIn(page, exposed!);
  await page.mouse.click(target.x, target.y);
  await expect(row(page, exposed!)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('surface-banner-message')).toHaveText(
    "'textText' 값으로 밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요",
  );
  expect(await docOf(page)).toStrictEqual(before);
});

test('selects the original root from the layers and by Escape, styles it, and refuses deleting, duplicating or moving it', async ({
  page,
}) => {
  await openReady(page);
  const { instance } = await buildUserRow(page);
  await dblclickOn(page, instance);
  await expect(banner(page)).toBeVisible();
  const component = Object.values((await docOf(page)).components)[0]!;
  const rootId = component.root;
  const [exposed] = (await docOf(page)).nodes[rootId]!.children;

  // The root is the layer panel's top row, and its background can be set.
  await expect(page.getByTestId('layer-row').first()).toHaveAttribute('data-node-id', rootId);
  await row(page, rootId).click();
  await expect(row(page, rootId)).toHaveAttribute('aria-selected', 'true');
  const background = field(page, 'style.background').locator('input');
  await background.fill('#ff0000');
  await background.press('Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[rootId]!.style['background'])
    .toBe('#ff0000');

  // From a child on the canvas, Escape climbs to the root.
  const at = await pointIn(page, exposed!);
  await page.mouse.click(at.x, at.y);
  await expect(row(page, exposed!)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(row(page, rootId)).toHaveAttribute('aria-selected', 'true');

  // Delete, ⌘D and an arrow leave the document as it was; Delete says why.
  const before = await docOf(page);
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('surface-banner-message')).toHaveText(
    '원본의 맨 위 요소는 지울 수 없습니다',
  );
  await page.keyboard.press('ControlOrMeta+d');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  expect(await docOf(page)).toStrictEqual(before);
  await expect(row(page, rootId)).toHaveAttribute('aria-selected', 'true');
});

test('puts nothing into an original whose root is one Text: palette Enter and a drop are refused with a sentence', async ({
  page,
}) => {
  await openReady(page);
  const { texts } = await buildStackOfTexts(page);
  const instance = await extractOne(page, texts[1]!);
  await dblclickOn(page, instance);
  await expect(banner(page)).toBeVisible();
  const before = await docOf(page);
  const refused = '원본의 맨 위 요소가 컨테이너가 아니라 넣을 수 없습니다';

  // A drag from the palette onto the original: no insertion line, nothing added.
  await page.getByRole('tab', { name: '도구' }).click();
  const root = Object.values(before.components)[0]!.root;
  const target = await pointIn(page, root);
  await page.getByLabel('컴포넌트 검색').fill('Button');
  const item = page.locator('[data-testid="palette-item"][data-entry-id="@linkly/ui-kit/Button"]');
  const from = (await item.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(page.getByTestId('canvas-insertion')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByTestId('surface-banner-message')).toHaveText(refused);
  expect(await docOf(page)).toStrictEqual(before);

  // Out and back in clears the sentence; then palette Enter is refused the same way.
  // dnd-kit swallows clicks for 50 ms after a drop (the drop's own click): wait that out.
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await expect(banner(page)).toHaveCount(0);
  await dblclickOn(page, instance);
  await expect(page.getByTestId('surface-banner-message')).toHaveCount(0);
  await insertFromPalette(page, 'Button', '@linkly/ui-kit/Button');
  await expect(page.getByTestId('surface-banner-message')).toHaveText(refused);
  expect(await docOf(page)).toStrictEqual(before);
});

test('enters an original inside an original and comes back one step at a time', async ({
  page,
}) => {
  await openReady(page);
  const { texts } = await buildStackOfTexts(page);
  // B: the third Text alone; A: the first Text and B's instance, named UserRow.
  const inner = await extractOne(page, texts[2]!);
  await row(page, texts[0]!).click();
  await row(page, inner).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await dialog(page).getByRole('textbox', { name: '이름', exact: true }).fill('UserRow');
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page)).toHaveCount(0);
  const doc = await docOf(page);
  const userRow = Object.values(doc.components).find((c) => c.name === 'UserRow')!;
  const inside = Object.values(doc.components).find((c) => c.name !== 'UserRow')!;
  const outer = localInstances(doc).find((node) => node.component?.id === userRow.id)!.id;
  const nested = localInstances(doc).find(
    (node) =>
      node.component?.id === inside.id && doc.nodes[userRow.root]!.children.includes(node.id),
  )!.id;

  await dblclickOn(page, outer);
  await expect(page.getByTestId('surface-banner-text')).toContainText('UserRow');
  await dblclickOn(page, nested);
  await expect(page.getByTestId('surface-banner-text')).toContainText(inside.name);
  await expect(page.getByTestId('layers-surface')).toHaveText(`${inside.name} 원본`);

  await page.getByRole('button', { name: 'UserRow 원본으로 돌아가기' }).click();
  await expect(page.getByTestId('surface-banner-text')).toContainText('UserRow');
  await expect(row(page, nested)).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(row(page, outer)).toHaveAttribute('aria-selected', 'true');
});
