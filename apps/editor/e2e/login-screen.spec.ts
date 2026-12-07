import { expect, test, type Page, type Response } from '@playwright/test';

// M1 done check: draw a login screen through the UI only (palette drag and Enter,
// canvas click and double-click, the property panel, the keyboard), reload and
// get the same IR, then 50 undos and 50 redos land on the same IR. The dev hooks
// (window.__linkly*, dev builds only) are only read, never used to make ops.
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface DevNode {
  kind: string;
  text?: string;
  children: string[];
  component?: { name: string };
  props: Record<string, unknown>;
  layout: { mode: string };
  style: Record<string, unknown>;
}
interface DevDoc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, DevNode>;
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: DevDoc;
      undoStack: unknown[];
      redoStack: unknown[];
    };
  };
  __linklyCanvasStore?: {
    getState: () => { status: string; rects: Record<string, Rect> };
  };
  __linklySelectionStore?: { getState: () => { selected: string[] } };
};

/** A deep copy of the whole document, as JSON. */
const docOf = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as DevWindow).__linklyStore?.getState().doc;
    return doc ? (JSON.parse(JSON.stringify(doc)) as DevDoc) : null;
  });
const history = (page: Page) =>
  page.evaluate(() => {
    const state = (window as DevWindow).__linklyStore?.getState();
    return state ? [state.undoStack.length, state.redoStack.length] : null;
  });
const rectOf = (page: Page, id: string) =>
  page.evaluate(
    (nodeId) => (window as DevWindow).__linklyCanvasStore?.getState().rects[nodeId] ?? null,
    id,
  );
const status = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null);
const selected = (page: Page) =>
  page.evaluate(() => (window as DevWindow).__linklySelectionStore?.getState().selected ?? []);
const rootOf = (doc: DevDoc) => Object.values(doc.pages)[0]!.root;

const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);
const paletteItem = (page: Page, entryId: string) =>
  page.locator(`[data-testid="palette-item"][data-entry-id="${entryId}"]`);

async function openReady(page: Page) {
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect.poll(() => status(page), { timeout: 5000 }).toBe('ready');
}

/** POST /api/projects/:id/ops, the autosave request (persistence.ts). */
const isSaveResponse = (response: Response) =>
  response.request().method() === 'POST' &&
  /^\/api\/projects\/[^/]+\/ops$/.test(new URL(response.url()).pathname) &&
  response.ok();

/**
 * Runs `edit`, then waits for an autosave answered after it started and for 저장됨
 * (shown only once no op is left to send), so every op `edit` made is on the server.
 */
async function saveAfter<T>(page: Page, edit: () => Promise<T>): Promise<T> {
  const response = page.waitForResponse(isSaveResponse, { timeout: 15_000 });
  const result = await edit();
  await response;
  await expect(page.getByTestId('save-status')).toHaveText('저장됨', { timeout: 10_000 });
  return result;
}

/** Moves keyboard focus to the page (the title is not focusable), keeping the selection. */
async function focusPage(page: Page) {
  await page.getByText('Linkly Canvas').click();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
}

async function press(page: Page, key: string, times: number) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

/** Document px → page px; the canvas is at 100% here. */
async function toPage(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('canvas-frame').boundingBox())!;
  return { x: box.x + x, y: box.y + y };
}

/** Centre of node `id` in page px. */
async function centreOf(page: Page, id: string) {
  await expect.poll(() => rectOf(page, id)).not.toBeNull();
  const rect = (await rectOf(page, id))!;
  return toPage(page, rect.x + Math.min(rect.width / 2, 40), rect.y + rect.height / 2);
}

async function dragFromPalette(page: Page, entryId: string, to: { x: number; y: number }) {
  const item = paletteItem(page, entryId);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  const from = (await item.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await expect(page.getByTestId('canvas-insertion')).toBeVisible();
  await page.mouse.up();
}

/** Enter on a palette item: into the selected container, or after the selected leaf. */
async function enterFromPalette(page: Page, entryId: string, search: string) {
  await page.getByLabel('컴포넌트 검색').fill(search);
  const item = paletteItem(page, entryId);
  await expect(item).not.toHaveAttribute('aria-disabled', 'true');
  await item.focus();
  await page.keyboard.press('Enter');
}

/**
 * Clicks node `id` on the canvas until it is the selection: right after an edit the
 * runtime may not have reported the new rects yet. A click only changes the selection.
 */
async function selectOnCanvas(page: Page, id: string) {
  await expect(async () => {
    const point = await centreOf(page, id);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => selected(page), { timeout: 1000 }).toEqual([id]);
  }).toPass({ timeout: 10_000 });
}

async function commitField(page: Page, key: string, value: string) {
  const input = field(page, key).locator('input');
  await input.fill(value);
  await input.press('Enter');
}

/** Double-click on the canvas, type, Enter: the runtime's in-place text edit. */
async function editInPlace(page: Page, id: string, text: string) {
  const point = await centreOf(page, id);
  await page.mouse.dblclick(point.x, point.y);
  const editor = page.frameLocator('[data-testid="canvas-frame"]').locator('[data-lc-text-edit]');
  await expect(editor).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  // The edit has ended in the editor too: clicks go to the overlay again.
  await expect(page.getByTestId('canvas-frame')).toHaveCSS('pointer-events', 'none');
}

async function reloadSameDoc(page: Page) {
  const before = await docOf(page);
  await page.reload();
  await openReady(page);
  expect(await docOf(page)).toStrictEqual(before);
  expect(await history(page)).toEqual([0, 0]);
}

/** A free frame under the page root and a Button inside it; returns their ids. */
async function freeFrameWithButton(page: Page) {
  const rootChildren = (await docOf(page))!.nodes[rootOf((await docOf(page))!)]!.children.length;
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).toEqual([]);
  await enterFromPalette(page, 'frame', 'Frame');
  await expect
    .poll(async () => (await docOf(page))!.nodes[rootOf((await docOf(page))!)]!.children.length)
    .toBe(rootChildren + 1);
  const doc = (await docOf(page))!;
  const frameId = doc.nodes[rootOf(doc)]!.children.at(-1)!;
  expect(doc.nodes[frameId]!.layout).toEqual({ mode: 'free' });
  await expect.poll(() => selected(page)).toEqual([frameId]);
  await enterFromPalette(page, '@linkly/ui-kit/Button', 'Button');
  await expect.poll(async () => (await docOf(page))!.nodes[frameId]!.children.length).toBe(1);
  const buttonId = (await docOf(page))!.nodes[frameId]!.children[0]!;
  return { frameId, buttonId };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await openReady(page);
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByTestId('canvas-zoom')).toHaveText('100%');
});

test('draws a login screen, reloads to the same IR, and 50 undos / 50 redos land on the same IR', async ({
  page,
}) => {
  // E: the empty document of a new project, with no history.
  const empty = (await docOf(page))!;
  expect(await history(page)).toEqual([0, 0]);
  // The document after each drawing step, by undo stack length. step() checks that the UI
  // action just done made exactly one history step, then keeps the document it left.
  const snapshots: DevDoc[] = [empty];
  const step = async () => {
    await expect.poll(async () => (await history(page))![0]).toBe(snapshots.length);
    snapshots.push((await docOf(page))!);
  };

  // ① A Stack (the card) dragged onto the empty page.
  await dragFromPalette(page, 'stack', await toPage(page, 120, 80));
  await expect
    .poll(async () => (await docOf(page))!.nodes[rootOf((await docOf(page))!)]!.children)
    .toHaveLength(1);
  await step();
  let doc = (await docOf(page))!;
  const root = rootOf(doc);
  const stackId = doc.nodes[root]!.children[0]!;
  await expect.poll(() => selected(page)).toEqual([stackId]);

  // ② Heading, Input, Input, Checkbox with Enter (each goes after the selected one)…
  const children = () =>
    page.evaluate(
      ([id]) => (window as DevWindow).__linklyStore!.getState().doc.nodes[id]!.children,
      [stackId] as const,
    );
  const entries: [string, string][] = [
    ['@linkly/ui-kit/Heading', 'Heading'],
    ['@linkly/ui-kit/Input', 'Input'],
    ['@linkly/ui-kit/Input', 'Input'],
    ['@linkly/ui-kit/Checkbox', 'Checkbox'],
  ];
  for (const [index, [entryId, search]] of entries.entries()) {
    await enterFromPalette(page, entryId, search);
    await expect.poll(async () => (await children()).length).toBe(index + 1);
    await step();
  }
  // …and the Button dragged under the Checkbox.
  const checkbox = (await children())[3]!;
  await expect.poll(() => rectOf(page, checkbox)).not.toBeNull();
  const checkboxRect = (await rectOf(page, checkbox))!;
  await page.getByLabel('컴포넌트 검색').fill('');
  await dragFromPalette(
    page,
    '@linkly/ui-kit/Button',
    await toPage(page, checkboxRect.x + 20, checkboxRect.y + checkboxRect.height + 8),
  );
  await expect.poll(async () => (await children()).length).toBe(5);
  await step();
  const [headingId, emailId, passwordId, checkboxId, buttonId] = (await children()) as [
    string,
    string,
    string,
    string,
    string,
  ];

  // ③ Texts: two in place on the canvas, the rest in the property panel.
  await editInPlace(page, headingId, '로그인');
  await step();
  await editInPlace(page, checkboxId, '로그인 상태 유지');
  await step();
  await selectOnCanvas(page, emailId);
  await commitField(page, 'props.label', '이메일');
  await step();
  await commitField(page, 'props.placeholder', 'you@example.com');
  await step();
  await selectOnCanvas(page, passwordId);
  await commitField(page, 'props.label', '비밀번호');
  await step();
  await field(page, 'props.type').locator('select').selectOption('password');
  await step();
  await selectOnCanvas(page, buttonId);
  await commitField(page, 'props.label', '로그인');
  await step();

  // ④ The IR: one card under the page root holding the five, in order, and no other node.
  doc = (await docOf(page))!;
  expect(Object.keys(doc.nodes).sort()).toEqual(
    [root, stackId, headingId, emailId, passwordId, checkboxId, buttonId].sort(),
  );
  expect(doc.nodes[root]!.children).toEqual([stackId]);
  expect(doc.nodes[stackId]).toMatchObject({ kind: 'frame', layout: { mode: 'stack' } });
  expect(doc.nodes[stackId]!.children).toEqual([
    headingId,
    emailId,
    passwordId,
    checkboxId,
    buttonId,
  ]);
  expect(doc.nodes[headingId]).toMatchObject({
    component: { name: 'Heading' },
    props: { text: '로그인' },
  });
  expect(doc.nodes[emailId]).toMatchObject({
    component: { name: 'Input' },
    props: { label: '이메일', placeholder: 'you@example.com' },
  });
  expect(doc.nodes[passwordId]).toMatchObject({
    component: { name: 'Input' },
    props: { label: '비밀번호', type: 'password' },
  });
  expect(doc.nodes[checkboxId]).toMatchObject({
    component: { name: 'Checkbox' },
    props: { label: '로그인 상태 유지' },
  });
  expect(doc.nodes[buttonId]).toMatchObject({
    component: { name: 'Button' },
    props: { label: '로그인' },
  });
  const canvas = page.frameLocator('[data-testid="canvas-frame"]');
  await expect(canvas.locator(`[data-lc-id="${buttonId}"]`)).toHaveText('로그인');

  // ⑤ L: the drawn document. Each ⌘Z undoes one drawing step (inserts, the drop, the
  // in-place edits, the panel edits) back to the document before it, down to E; each ⌘⇧Z
  // redoes one, up to L. Checking every step, not only E: undoing the inserts would hide a
  // wrong inverse of an edit made on the inserted nodes.
  const drawn = (await docOf(page))!;
  const steps = snapshots.length - 1;
  expect(steps).toBeGreaterThanOrEqual(10);
  expect(await history(page)).toEqual([steps, 0]);
  expect(snapshots[steps]).toStrictEqual(drawn);
  await focusPage(page);
  for (let i = steps; i > 0; i--) {
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => history(page)).toEqual([i - 1, steps - i + 1]);
    expect(await docOf(page), `after undoing step ${i}`).toStrictEqual(snapshots[i - 1]);
  }
  expect(await docOf(page)).toStrictEqual(empty);
  await saveAfter(page, async () => {
    for (let i = 1; i <= steps; i++) {
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect.poll(() => history(page)).toEqual([i, steps - i]);
      expect(await docOf(page), `after redoing step ${i}`).toStrictEqual(snapshots[i]);
    }
    expect(await docOf(page)).toStrictEqual(drawn);
  });

  // ⑥ The redone document is what the server keeps: a reload loads L, with no history.
  await reloadSameDoc(page);
  expect(await docOf(page)).toStrictEqual(drawn);

  // ⑦ A free frame with a Button for the arrow keys; saved and reloaded again so the
  // history holds only the 50 moves.
  await page.keyboard.press('ControlOrMeta+0');
  const free = await saveAfter(page, () => freeFrameWithButton(page));
  await reloadSameDoc(page);
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.getByTestId('canvas-zoom')).toHaveText('100%');

  // ⑧ 50 moves. One arrow press is one undo step (checked on the first).
  await selectOnCanvas(page, free.buttonId);
  await focusPage(page);
  const a = (await docOf(page))!;
  const start = a.nodes[free.buttonId]!.style;
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => history(page)).toEqual([1, 0]);
  await press(page, 'ArrowRight', 24);
  await press(page, 'ArrowDown', 25);
  await expect.poll(() => history(page)).toEqual([50, 0]);
  const b = (await docOf(page))!;
  expect(b.nodes[free.buttonId]!.style).toMatchObject({
    x: Number(start['x'] ?? 0) + 25,
    y: Number(start['y'] ?? 0) + 25,
  });

  // ⑨ ⌘Z ×50 → A; once more changes nothing. ⌘⇧Z ×50 → B; once more changes nothing.
  await press(page, 'ControlOrMeta+z', 50);
  await expect.poll(() => history(page)).toEqual([0, 50]);
  expect(await docOf(page)).toStrictEqual(a);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await history(page)).toEqual([0, 50]);
  expect(await docOf(page)).toStrictEqual(a);

  await saveAfter(page, async () => {
    await press(page, 'ControlOrMeta+Shift+z', 50);
    await expect.poll(() => history(page)).toEqual([50, 0]);
    expect(await docOf(page)).toStrictEqual(b);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await history(page)).toEqual([50, 0]);
    expect(await docOf(page)).toStrictEqual(b);
  });

  // ⑩ The server has B too.
  await reloadSameDoc(page);
  expect(await docOf(page)).toStrictEqual(b);
});

test('refuses abc as a position and a move of a locked node: no change, no history step', async ({
  page,
}) => {
  const { buttonId } = await freeFrameWithButton(page);
  await commitField(page, 'style.x', '40');
  await expect.poll(async () => (await docOf(page))!.nodes[buttonId]!.style['x']).toBe(40);
  const before = await docOf(page);
  const [steps] = (await history(page))!;

  // abc in x: an error on the field, the document and the history as they were.
  const x = field(page, 'style.x').locator('input');
  await x.fill('abc');
  await x.press('Enter');
  await expect(x).toHaveAttribute('aria-invalid', 'true');
  expect(await docOf(page)).toStrictEqual(before);
  expect(await history(page)).toEqual([steps, 0]);
  await x.press('Escape');
  await expect(x).toHaveValue('40');

  // Unlocked, an arrow moves it one step…
  await expect.poll(async () => (await rectOf(page, buttonId))?.x).toBe(40);
  // Both presses below come after the same focus step: the Button selected, focus on the page.
  await selectOnCanvas(page, buttonId);
  await focusPage(page);
  expect(await selected(page)).toEqual([buttonId]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await docOf(page))!.nodes[buttonId]!.style['x']).toBe(41);

  // …locked in the layer panel, the arrow keys do not. (A click on a locked node
  // selects its parent, so the selection from before the lock is kept.)
  await page.getByRole('tab', { name: '레이어' }).click();
  const row = page.locator(`[data-testid="layer-row"][data-node-id="${buttonId}"]`);
  await row.getByRole('button', { name: '잠그기' }).click();
  await expect(row.getByRole('button', { name: '잠금 해제' })).toBeVisible();
  await focusPage(page);
  expect(await selected(page)).toEqual([buttonId]);
  const locked = await docOf(page);
  const [lockedSteps] = (await history(page))!;
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  expect(await docOf(page)).toStrictEqual(locked);
  expect(await history(page)).toEqual([lockedSteps, 0]);
});
