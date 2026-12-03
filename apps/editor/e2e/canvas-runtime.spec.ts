import { expect, test, type Page } from '@playwright/test';

// Runs against the real editor (5173), API (3100) and canvas runtime (5174)
// servers. window.__linklyStore and window.__linklyCanvasStore exist only in
// dev builds; there is no UI that makes ops yet.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: { pages: Record<string, { root: string }> };
      dispatch: (op: unknown) => { ok: boolean };
    };
  };
  __linklyCanvasStore?: {
    getState: () => {
      status: string;
      rects: Record<string, Rect>;
      contentHeight: number;
      lastError: { scope: string; message: string } | null;
    };
  };
};

const STACK = {
  mode: 'stack',
  direction: 'column',
  gap: 8,
  align: 'start',
  justify: 'start',
  wrap: false,
};

const canvasState = (page: Page) =>
  page.evaluate(() => {
    const state = (window as DevWindow).__linklyCanvasStore?.getState();
    return state
      ? {
          status: state.status,
          rects: state.rects,
          contentHeight: state.contentHeight,
          lastError: state.lastError,
        }
      : null;
  });

const rootId = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as DevWindow).__linklyStore?.getState().doc;
    return doc ? (Object.values(doc.pages)[0]?.root ?? null) : null;
  });

const dispatch = (page: Page, op: unknown) =>
  page.evaluate((o) => (window as DevWindow).__linklyStore?.getState().dispatch(o).ok, op);

/** A frame holding a ui-kit Button 120px wide (200px on tablet), under the page root. */
async function insertButton(page: Page, frameId: string, buttonId: string, label: string) {
  const root = await rootId(page);
  expect(root).not.toBeNull();
  const ok = await dispatch(page, {
    t: 'insert',
    parent: root,
    index: 0,
    nodes: [
      {
        id: frameId,
        kind: 'frame',
        props: {},
        layout: STACK,
        style: {},
        children: [buttonId],
      },
      {
        id: buttonId,
        kind: 'instance',
        component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
        props: { label },
        layout: { mode: 'none' },
        style: { width: 120 },
        responsive: { tablet: { width: 200 } },
        children: [],
      },
    ],
  });
  expect(ok).toBe(true);
}

const rectWidth = async (page: Page, id: string) => (await canvasState(page))?.rects[id]?.width;

async function openReady(page: Page): Promise<number> {
  const started = Date.now();
  await page.goto('/');
  await expect.poll(async () => (await canvasState(page))?.status, { timeout: 3000 }).toBe('ready');
  return Date.now() - started;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('the runtime is ready within 3 s, draws an inserted Button and reports its new width', async ({
  page,
}) => {
  const readyMs = await openReady(page);
  console.log(`[canvas-runtime e2e] ready ${readyMs} ms after navigation`);
  expect(readyMs).toBeLessThan(3000);

  await insertButton(page, 'n_e2eframe01', 'n_e2ebutton1', 'Hello canvas');
  const frame = page.frameLocator('[data-testid="canvas-frame"]');
  await expect(frame.locator('[data-lc-id="n_e2ebutton1"]')).toHaveText('Hello canvas');
  await expect.poll(() => rectWidth(page, 'n_e2ebutton1')).toBe(120);
  await expect(page.getByTestId('canvas-empty')).toHaveCount(0);

  const changed = Date.now();
  expect(await dispatch(page, { t: 'setStyle', id: 'n_e2ebutton1', patch: { width: 260 } })).toBe(
    true,
  );
  await expect.poll(() => rectWidth(page, 'n_e2ebutton1'), { timeout: 1000 }).toBe(260);
  console.log(`[canvas-runtime e2e] rect updated ${Date.now() - changed} ms after setStyle`);
  await expect(frame.locator('[data-lc-id="n_e2ebutton1"]')).toHaveCSS('width', '260px');
});

test('ignores a message outside the protocol and keeps working', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'warning') warnings.push(msg.text());
  });
  await openReady(page);

  await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('[data-testid="canvas-frame"]');
    iframe?.contentWindow?.postMessage({ channel: 'linkly-canvas', v: 1, type: 'bogus' }, '*');
    iframe?.contentWindow?.postMessage({ channel: 'linkly-canvas', v: 9, type: 'setRoot' }, '*');
  });
  await expect
    .poll(() => warnings.filter((w) => w.startsWith('[canvas-runtime] ignored a message')).length)
    .toBe(2);
  await expect.poll(async () => (await canvasState(page))?.lastError?.scope).toBe('message');

  await insertButton(page, 'n_e2eframe02', 'n_e2ebutton2', 'Still alive');
  await expect(
    page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-id="n_e2ebutton2"]'),
  ).toHaveText('Still alive');
  expect((await canvasState(page))?.status).toBe('ready');
});

test('a document with only its root is ready and reports the root rect', async ({ page }) => {
  await openReady(page);
  const root = await rootId(page);
  expect(root).not.toBeNull();
  await expect
    .poll(async () => Object.keys((await canvasState(page))?.rects ?? {}))
    .toEqual([root]);
  const state = await canvasState(page);
  expect(state?.rects[root!]?.width).toBe(1440);
  await expect(page.getByTestId('canvas-empty')).toBeVisible();
  await expect(page.getByTestId('canvas-runtime-loading')).toHaveCount(0);
});

test('Tablet makes the iframe 768px wide and applies the tablet style', async ({ page }) => {
  await openReady(page);
  await insertButton(page, 'n_e2eframe03', 'n_e2ebutton3', 'Responsive');
  await expect.poll(() => rectWidth(page, 'n_e2ebutton3')).toBe(120);

  await page.getByRole('radio', { name: 'Tablet' }).click();
  await expect
    .poll(() => page.getByTestId('canvas-frame').evaluate((e) => e.getBoundingClientRect().width))
    .toBe(768);
  await expect.poll(() => rectWidth(page, 'n_e2ebutton3')).toBe(200);
  await expect(
    page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-id="n_e2ebutton3"]'),
  ).toHaveCSS('width', '200px');
});
