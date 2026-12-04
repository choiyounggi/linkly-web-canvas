import { expect, test, type Page } from '@playwright/test';

// Drop, resize and text editing on the real canvas (editor 5173, API 3100,
// runtime 5174). The setup goes through window.__linklyStore (dev builds only);
// everything after it goes through the UI.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Node {
  kind: string;
  text?: string;
  children: string[];
  component?: { name: string };
  style: Record<string, unknown>;
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: { pages: Record<string, { root: string }>; nodes: Record<string, Node> };
      dispatch: (op: unknown) => { ok: boolean };
    };
  };
  __linklyCanvasStore?: { getState: () => { status: string; rects: Record<string, Rect> } };
};

const STACK = 'n_e2estack01';
const TEXTS = ['n_e2etext001', 'n_e2etext002', 'n_e2etext003'];

const docOf = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as DevWindow).__linklyStore?.getState().doc;
    return doc ? (JSON.parse(JSON.stringify(doc.nodes)) as Record<string, Node>) : null;
  });
const rectOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyCanvasStore?.getState().rects[nodeId] ?? null,
    id,
  );
const status = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null);

async function openReady(page: Page, url = '/') {
  await page.goto(url);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** Document px → page px: the frame box's top left plus the zoomed offset (zoom is 100% here). */
async function toPage(page: Page, x: number, y: number) {
  const box = await page.getByTestId('canvas-frame').boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x + x, y: box!.y + y };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('drops a Button between two texts, resizes it to 120×32, edits a text, keeps it all, and undoes it', async ({
  page,
  context,
}) => {
  await openReady(page);
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByTestId('canvas-zoom')).toHaveText('100%');

  // A column stack (align start, so a width shows as is) holding three texts.
  const inserted = await page.evaluate(
    ([stack, texts]) => {
      const state = (window as DevWindow).__linklyStore!.getState();
      const root = Object.values(state.doc.pages)[0]!.root;
      const text = (id: string, value: string) => ({
        id,
        kind: 'text',
        text: value,
        props: {},
        layout: { mode: 'none' },
        style: {},
        children: [],
      });
      return state.dispatch({
        t: 'insert',
        parent: root,
        index: 0,
        nodes: [
          {
            id: stack,
            kind: 'frame',
            props: {},
            layout: {
              mode: 'stack',
              direction: 'column',
              gap: 8,
              align: 'start',
              justify: 'start',
              wrap: false,
            },
            style: {
              width: 400,
              paddingTop: 16,
              paddingRight: 16,
              paddingBottom: 16,
              paddingLeft: 16,
            },
            children: texts,
          },
          text(texts[0]!, 'first'),
          text(texts[1]!, 'second'),
          text(texts[2]!, 'third'),
        ],
      }).ok;
    },
    [STACK, TEXTS] as const,
  );
  expect(inserted).toBe(true);
  await expect.poll(() => rectOf(page, TEXTS[2]!)).not.toBeNull();
  const initial = await docOf(page);

  // ① Drag the palette's Button to between the second and third text.
  const second = (await rectOf(page, TEXTS[1]!))!;
  const third = (await rectOf(page, TEXTS[2]!))!;
  const target = await toPage(page, second.x + 20, (second.y + second.height + third.y) / 2);
  const item = page.locator('[data-testid="palette-item"][data-entry-id="@linkly/ui-kit/Button"]');
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  const from = (await item.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(page.getByTestId('canvas-insertion')).toBeVisible();
  await page.mouse.up();

  await expect.poll(async () => (await docOf(page))?.[STACK]?.children.length).toBe(4);
  const afterDrop = (await docOf(page))!;
  const buttonId = afterDrop[STACK]!.children[2]!;
  expect(afterDrop[buttonId]).toMatchObject({ kind: 'instance', component: { name: 'Button' } });
  expect(afterDrop[STACK]!.children).toEqual([TEXTS[0], TEXTS[1], buttonId, TEXTS[2]]);

  // ② The dropped Button is selected: drag its se handle to make it 120 × 32.
  await expect.poll(() => rectOf(page, buttonId)).not.toBeNull();
  const before = (await rectOf(page, buttonId))!;
  const handle = (await page.getByTestId('resize-handle-se').boundingBox())!;
  const hx = handle.x + handle.width / 2;
  const hy = handle.y + handle.height / 2;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + (120 - before.width) / 2, hy + (32 - before.height) / 2, { steps: 4 });
  await page.mouse.move(hx + 120 - before.width, hy + 32 - before.height, { steps: 4 });
  await expect(page.getByTestId('canvas-size-label')).toHaveText('120 × 32');
  await page.mouse.up();
  await expect
    .poll(async () => (await docOf(page))?.[buttonId]?.style)
    .toMatchObject({
      width: 120,
      height: 32,
    });
  await expect
    .poll(async () => {
      const rect = await rectOf(page, buttonId);
      return rect && [rect.width, rect.height];
    })
    .toEqual([120, 32]);

  // ③ Double-click the first text, type, Enter.
  const first = (await rectOf(page, TEXTS[0]!))!;
  const textPoint = await toPage(page, first.x + 10, first.y + first.height / 2);
  await page.mouse.dblclick(textPoint.x, textPoint.y);
  const field = page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-text-edit]');
  await expect(field).toBeFocused();
  await page.keyboard.type('edited text');
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect.poll(async () => (await docOf(page))?.[TEXTS[0]!]?.text).toBe('edited text');

  // ⑤ (before ④) Autosave, then a fresh load of the project has ①–③.
  await expect(page.getByTestId('save-status')).toHaveText('저장 중…');
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  const reloaded = await context.newPage();
  await reloaded.setViewportSize({ width: 1280, height: 800 });
  await openReady(reloaded, page.url());
  const saved = (await docOf(reloaded))!;
  expect(saved[STACK]!.children).toEqual([TEXTS[0], TEXTS[1], buttonId, TEXTS[2]]);
  expect(saved[buttonId]!.style).toMatchObject({ width: 120, height: 32 });
  expect(saved[TEXTS[0]!]!.text).toBe('edited text');
  await reloaded.close();

  // ④ ⌘Z three times: back to the document before ①.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => docOf(page)).toEqual(initial);
});

test('keeps the canvas from making ops while a text field has the keys, and Escape leaves a selection', async ({
  page,
}) => {
  await openReady(page);
  await page.keyboard.press('ControlOrMeta+0');
  await page.getByLabel('컴포넌트 검색').fill('Stack');
  const item = page.locator('[data-testid="palette-item"][data-entry-id="stack"]');
  await item.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => Object.keys((await docOf(page)) ?? {}).length).toBe(2);
  const stackId = await page.evaluate(() => {
    const state = (window as DevWindow).__linklyStore!.getState();
    return state.doc.nodes[Object.values(state.doc.pages)[0]!.root]!.children[0]!;
  });
  await expect(page.getByTestId('canvas-selection')).toHaveCount(1);

  // Backspace in the search box edits the text, not the canvas.
  await page.getByLabel('컴포넌트 검색').press('Backspace');
  expect((await docOf(page))?.[stackId]).toBeDefined();

  // Clicking the canvas gives the keys back to it: Escape on a child of the page
  // root clears the selection; Delete removes a selected stack; ⌘Z brings it back.
  const rect = (await rectOf(page, stackId))!;
  const point = await toPage(page, rect.x + 5, rect.y + 5);
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('canvas-selection')).toHaveCount(0);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('canvas-selection')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await docOf(page))?.[stackId]).toBeUndefined();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await docOf(page))?.[stackId]).toBeDefined();
});
