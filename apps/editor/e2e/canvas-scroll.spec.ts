import { expect, test, type Page } from '@playwright/test';

// A 1440px frame at 100% in a 1280×800 window is wider than the canvas area:
// the canvas area scrolls (not the page), and after scrolling a click still
// lands on the node under the pointer. Built through the UI; the dev hooks
// (window.__linkly*) are only read.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: {
        pages: Record<string, { root: string }>;
        nodes: Record<string, { children: string[]; style: Record<string, unknown> }>;
      };
    };
  };
  __linklyCanvasStore?: { getState: () => { status: string; rects: Record<string, Rect> } };
  __linklySelectionStore?: { getState: () => { selected: string[] } };
};

const status = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null);
const rectOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyCanvasStore?.getState().rects[nodeId] ?? null,
    id,
  );
const selected = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklySelectionStore?.getState().selected ?? []);
const rootChildren = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as DevWindow).__linklyStore?.getState().doc;
    const root = doc && Object.values(doc.pages)[0]?.root;
    return root ? doc.nodes[root]!.children : [];
  });
const childrenOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyStore?.getState().doc.nodes[nodeId]?.children ?? [],
    id,
  );
/** The canvas area's scroller and the page's own scroll sizes. */
const scrollSizes = (page: Page) =>
  page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('[data-testid="canvas-viewport"]');
    const pageScroller = document.scrollingElement!;
    return {
      viewport: viewport && {
        scrollWidth: viewport.scrollWidth,
        clientWidth: viewport.clientWidth,
        scrollHeight: viewport.scrollHeight,
        clientHeight: viewport.clientHeight,
      },
      page: { scrollWidth: pageScroller.scrollWidth, clientWidth: pageScroller.clientWidth },
    };
  });

const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`).locator('input');

async function insertFromPalette(page: Page, entryId: string, search: string) {
  await page.getByLabel('컴포넌트 검색').fill(search);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('scrolls the canvas area, not the page, to the right and bottom ends of a 1440×2000 frame at 100% and selects the nodes clicked there', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');

  // A free frame as wide as the page, and a Button inside it near the right edge.
  await insertFromPalette(page, 'frame', 'Frame');
  await expect.poll(async () => (await rootChildren(page)).length).toBe(1);
  const frameId = (await rootChildren(page))[0]!;
  await field(page, 'style.width').fill('fill');
  await field(page, 'style.width').press('Enter');
  await field(page, 'style.height').fill('2000');
  await field(page, 'style.height').press('Enter');
  await expect
    .poll(async () => {
      const rect = await rectOf(page, frameId);
      return rect && [rect.width, rect.height];
    })
    .toEqual([1440, 2000]);
  await insertFromPalette(page, '@linkly/ui-kit/Button', 'Button');
  await expect.poll(async () => (await childrenOf(page, frameId)).length).toBe(1);
  const buttonId = (await childrenOf(page, frameId))[0]!;
  await field(page, 'style.x').fill('1300');
  await field(page, 'style.x').press('Enter');
  await expect.poll(async () => (await rectOf(page, buttonId))?.x).toBe(1300);
  // A second Button at the bottom right (Enter puts it after the selected one, in the frame).
  await insertFromPalette(page, '@linkly/ui-kit/Button', 'Button');
  await expect.poll(async () => (await childrenOf(page, frameId)).length).toBe(2);
  const bottomId = (await childrenOf(page, frameId))[1]!;
  await field(page, 'style.x').fill('1300');
  await field(page, 'style.x').press('Enter');
  await field(page, 'style.y').fill('1900');
  await field(page, 'style.y').press('Enter');
  await expect
    .poll(async () => {
      const rect = await rectOf(page, bottomId);
      return rect && [rect.x, rect.y];
    })
    .toEqual([1300, 1900]);

  // Fit (⌘1): the frame fits, nothing to scroll sideways.
  await page.getByTestId('canvas-viewport').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('ControlOrMeta+1');
  await expect(page.getByTestId('canvas-zoom')).not.toHaveText('100%');
  await expect.poll(async () => (await scrollSizes(page)).viewport).not.toBeNull();
  const fitted = await scrollSizes(page);
  expect(fitted.viewport!.scrollWidth).toBe(fitted.viewport!.clientWidth);
  expect(fitted.page.scrollWidth).toBe(fitted.page.clientWidth);

  // 100% (⌘0): the canvas area scrolls both ways; the page does not.
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByTestId('canvas-zoom')).toHaveText('100%');
  const actual = await scrollSizes(page);
  expect(actual.viewport!.scrollWidth).toBeGreaterThan(actual.viewport!.clientWidth);
  expect(actual.viewport!.scrollHeight).toBeGreaterThan(actual.viewport!.clientHeight);
  expect(actual.page.scrollWidth).toBe(actual.page.clientWidth);
  // The canvas area itself stays inside the 1280px window.
  expect(
    await page
      .getByTestId('canvas-viewport')
      .evaluate((element) => element.getBoundingClientRect().right),
  ).toBeLessThanOrEqual(1280);

  // Scroll to the right end with the wheel, as a user does (a script can set scrollLeft
  // even on an overflow: hidden box): the frame's right edge shows inside the canvas area.
  const viewport = page.getByTestId('canvas-viewport');
  const viewportBox = (await viewport.boundingBox())!;
  const maxScroll = actual.viewport!.scrollWidth - actual.viewport!.clientWidth;
  await page.mouse.move(viewportBox.x + viewportBox.width / 2, viewportBox.y + 200);
  await page.mouse.wheel(maxScroll + 100, 0);
  await expect
    .poll(async () => Math.abs((await viewport.evaluate((e) => e.scrollLeft)) - maxScroll))
    .toBeLessThanOrEqual(1);
  const frameBox = (await page.getByTestId('canvas-frame').boundingBox())!;
  expect(frameBox.x + frameBox.width).toBeLessThanOrEqual(viewportBox.x + viewportBox.width);
  expect(frameBox.x + frameBox.width).toBeGreaterThan(viewportBox.x);
  expect(await page.evaluate(() => document.scrollingElement!.scrollLeft)).toBe(0);

  // Escape selects the frame (one level up); clicking the Button selects it, not the
  // frame, and the selection box sits on it.
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).toEqual([frameId]);
  const button = (await rectOf(page, buttonId))!;
  const target = {
    x: frameBox.x + button.x + button.width / 2,
    y: frameBox.y + button.y + button.height / 2,
  };
  expect(target.x).toBeLessThan(viewportBox.x + viewportBox.width);
  await page.mouse.click(target.x, target.y);
  await expect.poll(() => selected(page)).toEqual([buttonId]);
  const selection = (await page.getByTestId('canvas-selection').boundingBox())!;
  expect(Math.abs(selection.x - (frameBox.x + button.x))).toBeLessThanOrEqual(2);
  expect(Math.abs(selection.width - button.width)).toBeLessThanOrEqual(4);

  // Down to the bottom with the wheel: the frame's bottom edge shows, and a click on the
  // Button there selects it.
  const maxScrollY = actual.viewport!.scrollHeight - actual.viewport!.clientHeight;
  await page.mouse.move(viewportBox.x + viewportBox.width / 2, viewportBox.y + 200);
  await page.mouse.wheel(0, maxScrollY + 100);
  await expect
    .poll(async () => Math.abs((await viewport.evaluate((e) => e.scrollTop)) - maxScrollY))
    .toBeLessThanOrEqual(1);
  const lowered = (await page.getByTestId('canvas-frame').boundingBox())!;
  expect(lowered.y + lowered.height).toBeLessThanOrEqual(viewportBox.y + viewportBox.height);
  const bottom = (await rectOf(page, bottomId))!;
  const bottomPoint = {
    x: lowered.x + bottom.x + bottom.width / 2,
    y: lowered.y + bottom.y + bottom.height / 2,
  };
  expect(bottomPoint.y).toBeLessThan(viewportBox.y + viewportBox.height);
  await page.mouse.click(bottomPoint.x, bottomPoint.y);
  await expect.poll(() => selected(page)).toEqual([bottomId]);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
});
