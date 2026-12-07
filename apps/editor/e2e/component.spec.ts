import { expect, test, type Page } from '@playwright/test';

// 컴포넌트로 만들기, instance overrides and 분리 against the real editor (5173),
// API (3100) and canvas runtime (5174). Everything is done through the UI;
// window.__linklyStore (dev builds only) is read to check the document.
// The last test is the integration path across T3.1a–c: a click inside the
// instance on the canvas, its override on the canvas, and its generated code.
interface Node {
  id: string;
  kind: string;
  text?: string;
  props: Record<string, unknown>;
  children: string[];
  component?: { source: string; id?: string; name?: string };
}
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, Node>;
  components: Record<
    string,
    { id: string; name: string; root: string; props: { name: string; target: unknown }[] }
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

/** A JSON copy of the whole document. */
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
const nameField = (page: Page) => dialog(page).getByRole('textbox', { name: '이름', exact: true });
const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);

async function openReady(page: Page, url = '/') {
  await page.goto(url);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Waits for the autosave that follows the last op. */
async function settleSave(page: Page) {
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨', { timeout: 5000 });
}

/** Presses Enter on palette item `entryId` (found by searching `query`). */
async function insertFromPalette(page: Page, query: string, entryId: string) {
  await page.getByLabel('컴포넌트 검색').fill(query);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

/**
 * Through the palette: a Stack holding three Texts, the first edited to "Alice"
 * by double-clicking it on the canvas. Returns the stack and text ids.
 */
async function buildStackOfTexts(page: Page) {
  await page.keyboard.press('ControlOrMeta+0');
  await insertFromPalette(page, 'Stack', 'stack');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(1);
  const stack = rootChildren(await docOf(page))[0]!;
  // The stack is selected, so the first Text goes in it; each next one after the selected Text.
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

/** Selects the rows of `first` to `last` in the layer panel: a click, then a Shift-click. */
async function selectRange(page: Page, first: string, last: string) {
  await row(page, first).click();
  await row(page, last).click({ modifiers: ['Shift'] });
}

/** ⌘⌥K with the three texts selected, named UserRow, the first text exposed; returns the instance id. */
async function extractUserRow(page: Page, texts: string[]) {
  await selectRange(page, texts[0]!, texts[2]!);
  for (const id of texts) await expect(row(page, id)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await expect(dialog(page)).toBeVisible();
  await nameField(page).fill('UserRow');
  const first = dialog(page).getByTestId('extract-candidate').first();
  await expect(first).toContainText('Alice');
  await first.getByRole('checkbox').check();
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => localInstances(await docOf(page)).length).toBe(1);
  return localInstances(await docOf(page))[0]!.id;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('makes UserRow from three texts in one undo step, redoes it, and keeps it after a reload', async ({
  page,
  context,
}) => {
  await openReady(page);
  const { stack, texts } = await buildStackOfTexts(page);
  const before = await docOf(page);

  const instance = await extractUserRow(page, texts);
  const after = await docOf(page);
  const components = Object.values(after.components);
  expect(components).toHaveLength(1);
  expect(components[0]).toMatchObject({ name: 'UserRow', props: [{ name: 'textText' }] });
  expect(after.nodes[stack]!.children).toEqual([instance]);
  expect(after.nodes[instance]).toMatchObject({
    kind: 'instance',
    component: { source: 'local', id: components[0]!.id },
    props: {},
    children: [],
  });
  for (const id of texts) expect(after.nodes[id]).toBeUndefined();
  // The new instance is selected and focus left the dialog for the page.
  await expect(row(page, instance)).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  // One ⌘Z: exactly the document from before.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => docOf(page)).toStrictEqual(before);
  // ⌘⇧Z: exactly the document from after.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => docOf(page)).toStrictEqual(after);

  // Saved, and a fresh load of the project has the same document.
  await settleSave(page);
  const reloaded = await context.newPage();
  await reloaded.setViewportSize({ width: 1280, height: 800 });
  await openReady(reloaded, page.url());
  expect(await docOf(reloaded)).toStrictEqual(after);
  await reloaded.close();
});

test('overrides an exposed value from the property panel, resets it, then detaches and undoes', async ({
  page,
}) => {
  await openReady(page);
  const { stack, texts } = await buildStackOfTexts(page);
  const instance = await extractUserRow(page, texts);

  // Select the instance from the layer panel.
  await row(page, instance).click();
  await expect(page.getByTestId('inspector-component-name')).toHaveText('UserRow');
  await expect(page.getByTestId('inspector-instance-count')).toHaveText('인스턴스 1곳');
  const input = field(page, 'props.textText').getByRole('textbox');
  await expect(input).toHaveValue('Alice');
  await input.fill('Bob');
  await input.press('ControlOrMeta+Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[instance]!.props)
    .toEqual({
      textText: 'Bob',
    });
  await expect(field(page, 'props.textText')).toHaveAttribute('data-overridden', 'true');
  // The canvas draws the override inside the instance.
  const drawn = page
    .frameLocator('[data-testid="canvas-frame"]')
    .locator(`[data-lc-id="${instance}"]`);
  await expect(drawn).toContainText('Bob');
  await expect(drawn).not.toContainText('Alice');

  await page.getByRole('button', { name: 'textText 기본값으로' }).click();
  await expect.poll(async () => (await docOf(page)).nodes[instance]!.props).toEqual({});
  await expect(input).toHaveValue('Alice');
  await expect(field(page, 'props.textText')).not.toHaveAttribute('data-overridden', 'true');

  // 분리: plain nodes again — a frame holding three Texts — and the instance is gone.
  const withInstance = await docOf(page);
  await page.getByRole('button', { name: '분리' }).click();
  await expect.poll(async () => localInstances(await docOf(page))).toEqual([]);
  const detached = await docOf(page);
  const [rootId] = detached.nodes[stack]!.children;
  expect(detached.nodes[stack]!.children).toHaveLength(1);
  expect(detached.nodes[rootId!]!.kind).toBe('frame');
  const copies = detached.nodes[rootId!]!.children.map((id) => detached.nodes[id]!);
  expect(copies.map((node) => [node.component?.name, node.props['text']])).toEqual([
    ['Text', 'Alice'],
    ['Text', '텍스트'],
    ['Text', '텍스트'],
  ]);
  await expect(row(page, rootId!)).toHaveAttribute('aria-selected', 'true');

  // ⌘Z brings the instance back; ⌘⌥B (from the layer row) detaches again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => docOf(page)).toStrictEqual(withInstance);
  await row(page, instance).click();
  await page.keyboard.press('ControlOrMeta+Alt+KeyB');
  await expect.poll(async () => localInstances(await docOf(page))).toEqual([]);
});

test('selects the instance from a click inside it on the canvas, draws its override, and generates its file', async ({
  page,
}) => {
  await openReady(page);
  const { stack, texts } = await buildStackOfTexts(page);
  const instance = await extractUserRow(page, texts);
  const doc = await docOf(page);
  const component = Object.values(doc.components)[0]!;
  const inner = [component.root, ...doc.nodes[component.root]!.children];
  expect(inner).toHaveLength(4);

  // Nothing inside the instance is a canvas target: only the instance has a rect.
  await expect.poll(() => rectOf(page, instance)).not.toBeNull();
  for (const id of inner) expect(await rectOf(page, id)).toBeNull();

  // Select the stack, then click the last text inside the instance on the canvas.
  await row(page, stack).click();
  await expect(row(page, instance)).not.toHaveAttribute('aria-selected', 'true');
  const rect = (await rectOf(page, instance))!;
  const frame = (await page.getByTestId('canvas-frame').boundingBox())!;
  await page.mouse.click(frame.x + rect.x + 5, frame.y + rect.y + (rect.height * 5) / 6);
  await expect(row(page, instance)).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, stack)).not.toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('inspector-component-name')).toHaveText('UserRow');

  // The override is drawn inside the instance on the canvas.
  const input = field(page, 'props.textText').getByRole('textbox');
  await input.fill('Bob');
  await input.press('ControlOrMeta+Enter');
  const drawn = page
    .frameLocator('[data-testid="canvas-frame"]')
    .locator(`[data-lc-id="${instance}"]`);
  await expect(drawn).toContainText('Bob');
  await expect(drawn).not.toContainText('Alice');

  // The code tab: the component's own file, and the page renders it with the override.
  await page.getByRole('tab', { name: '코드' }).click();
  const file = (path: string) =>
    page.getByTestId('codeview-file').filter({ has: page.getByText(path, { exact: true }) });
  const content = page.getByTestId('codeview-content');
  await file('src/components/UserRow/UserRow.tsx').click({ timeout: 30_000 });
  await expect(content).toHaveAttribute('data-path', 'src/components/UserRow/UserRow.tsx');
  await expect(content).toContainText('export function UserRow(props: UserRowProps)');
  await expect(content).toContainText("props.textText ?? 'Alice'");
  await page
    .getByTestId('codeview-file')
    .filter({ hasText: /\.view\.tsx$/ })
    .click();
  await expect(content).toContainText('<UserRow textText="Bob" />');
});

test('refuses nodes under different parents with a sentence and no change, and extracts a single node', async ({
  page,
}) => {
  await openReady(page);
  const { stack, texts } = await buildStackOfTexts(page);
  const before = await docOf(page);

  // The stack and a text inside it do not share a parent.
  await row(page, stack).click();
  await row(page, texts[1]!).click({ modifiers: ['ControlOrMeta'] });
  await expect(row(page, stack)).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, texts[1]!)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+Alt+KeyK');
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(
    '같은 부모 안에 나란히 있는 노드만 묶을 수 있습니다',
  );
  expect(await docOf(page)).toStrictEqual(before);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, texts[1]!)).toBeFocused();
  expect(await docOf(page)).toStrictEqual(before);

  // One node: its copy is the component root, the instance takes its place.
  await row(page, texts[1]!).click();
  await page.getByRole('button', { name: '컴포넌트로 만들기' }).click();
  // "Text" is the ui-kit component the generated code imports: the default steps past it.
  await expect(nameField(page)).toHaveValue('Text2');
  await dialog(page).getByRole('button', { name: '만들기' }).click();
  await expect(dialog(page)).toHaveCount(0);
  const after = await docOf(page);
  const [component] = Object.values(after.components);
  expect(component).toMatchObject({ name: 'Text2', props: [] });
  expect(after.nodes[component!.root]).toMatchObject({
    kind: 'instance',
    component: { source: 'pack', name: 'Text' },
  });
  const children = after.nodes[stack]!.children;
  expect(children).toHaveLength(3);
  expect(children[0]).toBe(texts[0]);
  expect(after.nodes[children[1]!]).toMatchObject({ component: { source: 'local' } });
  expect(children[2]).toBe(texts[2]);
});
