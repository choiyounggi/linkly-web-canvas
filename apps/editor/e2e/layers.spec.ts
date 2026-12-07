import { expect, test, type Page } from '@playwright/test';

// The layer panel against the real editor (5173), API (3100) and canvas runtime
// (5174). window.__linklyStore exists only in dev builds.
interface DevNode {
  children: string[];
  meta?: { name?: string; hidden?: boolean };
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: { pages: Record<string, { root: string }>; nodes: Record<string, DevNode> };
      dispatch: (op: unknown) => { ok: boolean };
      undo: () => { ok: boolean };
    };
  };
  __linklyCanvasStore?: { getState: () => { status: string; rects: Record<string, unknown> } };
};

const STACK = 'n_e2elstack1';
const TEXTS = ['n_e2eltext01', 'n_e2eltext02', 'n_e2eltext03'];

const node = (page: Page, id: string) =>
  page.evaluate((nodeId) => {
    const found = (window as DevWindow).__linklyStore?.getState().doc.nodes[nodeId];
    return found ? { children: found.children, meta: found.meta ?? {} } : null;
  }, id);

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="layer-row"][data-node-id="${id}"]`);

/** A column stack under the page root holding the three texts; true when the store took it. */
const insertStack = (page: Page) =>
  page.evaluate(
    ({ stack, texts }) => {
      const state = (window as DevWindow).__linklyStore!.getState();
      const root = Object.values(state.doc.pages)[0]!.root;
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
            style: {},
            children: texts,
          },
          ...texts.map((id, i) => ({
            id,
            kind: 'text',
            text: `Item ${i + 1}`,
            props: {},
            layout: { mode: 'none' },
            style: {},
            children: [],
          })),
        ],
      }).ok;
    },
    { stack: STACK, texts: TEXTS },
  );

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status))
    .toBe('ready');
});

test('reorders, renames and hides a node from the layer panel, undoes the hide, and keeps focus when the focused node is removed', async ({
  page,
}) => {
  await page.getByRole('tab', { name: '레이어' }).click();
  await expect(page.getByTestId('layers-empty')).toBeVisible();

  const inserted = await insertStack(page);
  expect(inserted).toBe(true);
  await expect(page.getByTestId('layer-row')).toHaveCount(4);
  await expect(page.getByTestId('layers-empty')).toHaveCount(0);

  // Drag the third text to the top quarter of the first one.
  const from = (await row(page, TEXTS[2]!).boundingBox())!;
  const to = (await row(page, TEXTS[0]!).boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + from.height / 2 - 10, { steps: 3 });
  await page.mouse.move(to.x + 60, to.y + 3, { steps: 5 });
  await expect(page.getByTestId('layer-drop-indicator')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId('layer-drop-indicator')).toHaveCount(0);
  await expect
    .poll(async () => (await node(page, STACK))?.children)
    .toEqual([TEXTS[2], TEXTS[0], TEXTS[1]]);

  // Rename the first text by double-clicking its name.
  await row(page, TEXTS[0]!).getByText('Item 1').dblclick();
  const field = page.getByRole('textbox', { name: '레이어 이름' });
  await expect(field).toBeFocused();
  await field.fill('Headline');
  await field.press('Enter');
  await expect(row(page, TEXTS[0]!)).toContainText('Headline');
  await expect.poll(async () => (await node(page, TEXTS[0]!))?.meta.name).toBe('Headline');

  // Hide it: the runtime stops drawing it.
  const canvas = page.frameLocator('[data-testid="canvas-frame"]');
  await expect(canvas.locator(`[data-lc-id="${TEXTS[0]}"]`)).toHaveText('Item 1');
  await row(page, TEXTS[0]!).getByRole('button', { name: '숨기기' }).click();
  await expect(row(page, TEXTS[0]!).getByRole('button', { name: '보이기' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(canvas.locator(`[data-lc-id="${TEXTS[0]}"]`)).toHaveCount(0);

  // ⌘Z (the editor keymap; focus is on the 보이기 button, not a text field): drawn again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(canvas.locator(`[data-lc-id="${TEXTS[0]}"]`)).toHaveText('Item 1');
  await expect(row(page, TEXTS[0]!).getByRole('button', { name: '숨기기' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect((await node(page, TEXTS[0]!))?.meta.hidden).toBeUndefined();

  // Rows: stack, text 3, text 1, text 2. Removing the focused text 1 elsewhere moves focus to
  // the row now at its place, and the arrow keys still reach the tree.
  await row(page, TEXTS[0]!).focus();
  const removed = await page.evaluate(
    (id) => (window as DevWindow).__linklyStore!.getState().dispatch({ t: 'remove', id }).ok,
    TEXTS[0]!,
  );
  expect(removed).toBe(true);
  await expect(row(page, TEXTS[1]!)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, TEXTS[2]!)).toBeFocused();
});

test('deleting a node from the canvas leaves keyboard focus out of the layer panel', async ({
  page,
}) => {
  await page.getByRole('tab', { name: '레이어' }).click();
  expect(await insertStack(page)).toBe(true);
  await expect(page.getByTestId('layer-row')).toHaveCount(4);

  // Select the second text by clicking it on the canvas (the overlay takes the click).
  // The overlay hit-tests against measured rects, so wait until the runtime has reported this one.
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as DevWindow).__linklyCanvasStore?.getState().rects[id] ?? null,
        TEXTS[1]!,
      ),
    )
    .not.toBeNull();
  const canvas = page.frameLocator('[data-testid="canvas-frame"]');
  const box = (await canvas.locator(`[data-lc-id="${TEXTS[1]}"]`).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(row(page, TEXTS[1]!)).toHaveAttribute('aria-selected', 'true');
  const tree = page.getByRole('tree', { name: '레이어' });
  expect(await tree.evaluate((element) => element.contains(document.activeElement))).toBe(false);

  await page.keyboard.press('Delete');
  await expect(row(page, TEXTS[1]!)).toHaveCount(0);
  expect(await node(page, TEXTS[1]!)).toBeNull();
  expect(await tree.evaluate((element) => element.contains(document.activeElement))).toBe(false);
});
