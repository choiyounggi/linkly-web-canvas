import { expect, test, type Page } from '@playwright/test';

// Component variants (T3.3c) against the real editor (5173), API (3100) and
// canvas runtime (5174): an axis added in the 컴포넌트 panel, a variant style
// edited and previewed on the original, an instance choosing it, the code,
// an option renamed, and an axis removed after its confirmation, then ⌘Z.
// Everything is done through the UI; window.__linklyStore (dev builds only)
// is only read, to check the document.
interface Node {
  id: string;
  props: Record<string, unknown>;
  children: string[];
  style: Record<string, unknown>;
  variantStyles?: Record<string, Record<string, Record<string, unknown>>>;
  component?: { source: string; id?: string };
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node>;
  components: Record<
    string,
    { id: string; root: string; variants?: { name: string; options: string[]; default: string }[] }
  >;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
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
const variantSection = (page: Page) => page.getByTestId('variant-section');
const axisRow = (page: Page, name: string) =>
  variantSection(page).locator(`[data-testid="variant-axis"][data-axis="${name}"]`);
const canvas = (page: Page) => page.frameLocator('[data-testid="canvas-frame"]');
/** The computed background of node `id` drawn as itself (the original's nodes). */
const ownBackground = (page: Page, id: string) =>
  canvas(page)
    .locator(`[data-lc-id="${id}"]`)
    .evaluate((element) => getComputedStyle(element).backgroundColor);
/** The computed background of component node `id` drawn inside instance `instance`. */
const backgroundIn = (page: Page, instance: string, id: string) =>
  canvas(page)
    .locator(`[data-lc-id="${instance}"] .lc-${id}`)
    .evaluate((element) => getComputedStyle(element).backgroundColor);

async function openReady(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Presses Enter on palette item `entryId` (found by searching `query`) on the 도구 tab. */
async function insertFromPalette(page: Page, query: string, entryId: string) {
  await page.getByRole('tab', { name: '도구' }).click();
  await page.getByLabel('컴포넌트 검색').fill(query);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

/** A Stack holding three Texts, the first edited to "Alice"; made into UserRow. Returns its instance. */
async function buildUserRow(page: Page) {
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
  const edit = canvas(page).locator('[data-lc-text-edit]');
  await expect(edit).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Alice');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await docOf(page)).nodes[texts[0]!]!.props['text']).toBe('Alice');

  await page.getByRole('tab', { name: '레이어' }).click();
  await row(page, texts[0]!).click();
  await row(page, texts[2]!).click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await extractDialog(page).getByRole('textbox', { name: '이름', exact: true }).fill('UserRow');
  await extractDialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(extractDialog(page)).toHaveCount(0);
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(1);
  return localInstances(await docOf(page))[0]!.id;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('an axis added, a variant background previewed on the original and chosen by an instance, renamed, removed and ⌘Z', async ({
  page,
}) => {
  await openReady(page);
  const instance = await buildUserRow(page);
  const componentId = Object.keys((await docOf(page)).components)[0]!;
  const root = (await docOf(page)).components[componentId]!.root;

  // 편집 on the palette item opens the original.
  await page.getByRole('tab', { name: '도구' }).click();
  await page.getByLabel('컴포넌트 검색').fill('');
  await page.getByRole('button', { name: 'UserRow 편집' }).click();
  await expect(variantSection(page).getByTestId('variant-empty')).toHaveText('변형이 없습니다');

  // 축 추가: size with sm, lg (default sm).
  const add = variantSection(page).getByRole('group', { name: '축 추가' });
  await add.getByLabel('새 축 이름').fill('size');
  await add.getByLabel('옵션 1').fill('sm');
  await add.getByLabel('옵션 2').fill('lg');
  await add.getByRole('button', { name: '축 추가' }).click();
  await expect
    .poll(async () => (await docOf(page)).components[componentId]!.variants)
    .toEqual([{ name: 'size', options: ['sm', 'lg'], default: 'sm' }]);

  // The root of the original, then the variant lg: the background goes into its layer.
  await page.getByRole('tab', { name: '레이어' }).click();
  await row(page, root).click();
  await expect(canvas(page).locator(`[data-lc-id="${root}"]`)).toBeVisible();
  const baseBackground = await ownBackground(page, root);
  const target = page.getByTestId('variant-target').getByLabel('size');
  await target.selectOption('lg');
  await expect(page.getByTestId('state-tabs-blocked')).toHaveText(
    '상태와 변형은 함께 고칠 수 없습니다',
  );
  const background = field(page, 'style.background').locator('input');
  await background.fill('#ff0000');
  await background.press('Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[root]!.variantStyles?.['size']?.['lg'])
    .toEqual({ background: '#ff0000' });
  expect((await docOf(page)).nodes[root]!.style['background']).toBeUndefined();
  await expect(field(page, 'style.background').getByTestId('override-note')).toHaveText('덮어씀');
  await expect.poll(() => ownBackground(page, root)).toBe('rgb(255, 0, 0)');

  // 모든 변형(기본): the original is drawn with its base style again.
  await target.selectOption('');
  await expect.poll(() => ownBackground(page, root)).toBe(baseBackground);

  // On the page, the instance chooses lg in its section.
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await row(page, instance).click();
  const sizeSelect = field(page, 'variant.size').getByLabel('size');
  await expect(sizeSelect).toHaveValue('');
  await expect(sizeSelect.locator('option').first()).toHaveText('기본(sm)');
  await expect.poll(() => backgroundIn(page, instance, root)).toBe(baseBackground);
  await sizeSelect.selectOption('lg');
  await expect.poll(async () => (await docOf(page)).nodes[instance]!.props['size']).toBe('lg');
  await expect.poll(() => backgroundIn(page, instance, root)).toBe('rgb(255, 0, 0)');

  // The code: the component takes size, the page passes lg.
  await page.getByRole('tab', { name: '코드' }).click();
  const content = page.getByTestId('codeview-content');
  await page
    .getByTestId('codeview-file')
    .filter({ has: page.getByText('src/components/UserRow/UserRow.tsx', { exact: true }) })
    .click({ timeout: 30_000 });
  await expect(content).toContainText("size?: 'sm' | 'lg'");
  await page
    .getByTestId('codeview-file')
    .filter({ hasText: /\.view\.tsx$/ })
    .click();
  await expect(content).toContainText('size="lg"');
  await page.getByRole('tab', { name: '속성' }).click();

  // 원본 편집, then the option lg renamed large: the instance's value follows, its style stays.
  await row(page, instance).click();
  await page.getByRole('button', { name: '원본 편집' }).click();
  const option = axisRow(page, 'size').getByLabel('size 옵션 lg 이름');
  await option.fill('large');
  await option.press('Enter');
  await expect.poll(async () => (await docOf(page)).nodes[instance]!.props['size']).toBe('large');
  expect((await docOf(page)).nodes[root]!.variantStyles).toEqual({
    size: { large: { background: '#ff0000' } },
  });

  // 축 빼기: the confirmation lists the one instance; 빼기 removes it all.
  await axisRow(page, 'size').getByRole('button', { name: 'size 축 빼기' }).click();
  const confirm = page.getByTestId('variant-remove-dialog');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('변형 스타일 1개와 인스턴스 1곳의 선택이 지워집니다');
  await expect(confirm.getByTestId('variant-remove-override')).toHaveCount(1);
  await confirm.getByRole('button', { name: '빼기' }).click();
  await expect(confirm).toHaveCount(0);
  await expect
    .poll(async () => (await docOf(page)).components[componentId]!.variants)
    .toBeUndefined();
  expect((await docOf(page)).nodes[instance]!.props['size']).toBeUndefined();
  expect((await docOf(page)).nodes[root]!.variantStyles).toBeUndefined();

  // One ⌘Z brings back the axis, the style and the instance's choice.
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => (await docOf(page)).components[componentId]!.variants)
    .toEqual([{ name: 'size', options: ['sm', 'large'], default: 'sm' }]);
  expect((await docOf(page)).nodes[instance]!.props['size']).toBe('large');
  expect((await docOf(page)).nodes[root]!.variantStyles).toEqual({
    size: { large: { background: '#ff0000' } },
  });
  await page.getByRole('button', { name: '페이지로 돌아가기' }).click();
  await expect.poll(() => backgroundIn(page, instance, root)).toBe('rgb(255, 0, 0)');
});
