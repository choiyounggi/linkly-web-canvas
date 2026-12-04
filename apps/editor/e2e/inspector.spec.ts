import { expect, test, type Page } from '@playwright/test';

// The property panel against the real editor, API and canvas runtime servers.
// window.__linklyStore and window.__linklySelectionStore exist only in dev
// builds; they put a Button on the page and select it.
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: {
        pages: Record<string, { root: string }>;
        nodes: Record<string, { props: Record<string, unknown>; style: Record<string, unknown> }>;
      };
      dispatch: (op: unknown) => { ok: boolean };
      undo: () => { ok: boolean };
    };
  };
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklySelectionStore?: { getState: () => { select: (ids: string[]) => void } };
};

const BUTTON = 'n_e2einsp001';

const node = (page: Page) =>
  page.evaluate(
    (id) => (window as DevWindow).__linklyStore?.getState().doc.nodes[id] ?? null,
    BUTTON,
  );

const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('edits a Button label, refuses abc as a width, and undo brings the label back', async ({
  page,
}) => {
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status), {
      timeout: 5000,
    })
    .toBe('ready');

  const inserted = await page.evaluate((id) => {
    const store = (window as DevWindow).__linklyStore!.getState();
    const root = Object.values(store.doc.pages)[0]!.root;
    return store.dispatch({
      t: 'insert',
      parent: root,
      index: 0,
      nodes: [
        {
          id,
          kind: 'instance',
          component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
          props: { label: 'Before' },
          layout: { mode: 'none' },
          style: { width: 120 },
          children: [],
        },
      ],
    }).ok;
  }, BUTTON);
  expect(inserted).toBe(true);
  const canvasButton = page
    .frameLocator('[data-testid="canvas-frame"]')
    .locator(`[data-lc-id="${BUTTON}"]`);
  await expect(canvasButton).toHaveText('Before');

  await expect(page.getByTestId('inspector-empty')).toBeVisible();
  await page.evaluate(
    (id) => (window as DevWindow).__linklySelectionStore!.getState().select([id]),
    BUTTON,
  );
  await expect(page.getByTestId('inspector-node-label')).toHaveText('Button');

  // label → Enter: the document and the runtime iframe both change.
  const label = field(page, 'props.label').locator('input');
  await expect(label).toHaveValue('Before');
  await label.fill('After');
  await label.press('Enter');
  await expect.poll(async () => (await node(page))?.props['label']).toBe('After');
  await expect(canvasButton).toHaveText('After');

  // abc as a width: an error message and no change.
  const width = field(page, 'style.width').locator('input');
  await width.fill('abc');
  await width.press('Enter');
  await expect(width).toHaveAttribute('aria-invalid', 'true');
  const errorId = await width.getAttribute('aria-describedby');
  expect(errorId).not.toBeNull();
  await expect(page.locator(`[id="${errorId}"]`)).toHaveText(
    '숫자, fill, hug, 50% 중 하나를 입력하세요',
  );
  expect((await node(page))?.style['width']).toBe(120);
  await width.press('Escape');
  await expect(width).toHaveValue('120');

  // Undo (⌘Z lands with the T1.9 keymap; the store's undo is the same action).
  expect(await page.evaluate(() => (window as DevWindow).__linklyStore!.getState().undo().ok)).toBe(
    true,
  );
  await expect(label).toHaveValue('Before');
  expect((await node(page))?.props['label']).toBe('Before');
  await expect(canvasButton).toHaveText('Before');
});
