// Loads the login fixture's compiled CSS into a real browser and measures the
// layout, so the check is on what Chromium does with the CSS, not on its text.
import type { CanvasDocument, NodeId } from '@linkly/ir';
import { expect, test, type Page } from '@playwright/test';
import { BASE_CSS, compileDocumentCss, tokensToCss } from '../src/index';
import { column, docOf, loginDocument, node, row } from '../src/test-helpers';

const classNameFor = (id: NodeId) => `lc-${id}`;

/** Every node as a <div> (text nodes carry their text), nested as in the tree. */
function markup(doc: CanvasDocument, id: NodeId): string {
  const node = doc.nodes[id];
  if (node === undefined) throw new Error(`node ${id} does not exist`);
  const inner = node.text ?? node.children.map((child) => markup(doc, child)).join('');
  return `<div class="${classNameFor(id)}" data-id="${id}">${inner}</div>`;
}

/** Renders the document's page with its compiled CSS, after `baseCss`, at `width` px. */
async function render(page: Page, doc: CanvasDocument, width: number, baseCss = ''): Promise<void> {
  const root = doc.pages['page']?.root as NodeId;
  const css = `${baseCss}${tokensToCss(doc.tokens)}\n\n${compileDocumentCss(doc, { classNameFor })}`;
  await page.setViewportSize({ width, height: 800 });
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style></head><body>${markup(doc, root)}</body></html>`,
  );
}

const widthOf = (page: Page, id: string): Promise<number> =>
  page.locator(`[data-id="${id}"]`).evaluate((el) => el.getBoundingClientRect().width);

test('a fill child in a stack row takes the space its siblings leave', async ({ page }) => {
  await render(page, loginDocument(), 1280);

  const rects = await page.evaluate(() =>
    Object.fromEntries(
      ['card', 'actions', 'remember', 'submit'].map((id) => {
        const rect = document.querySelector(`[data-id="${id}"]`)?.getBoundingClientRect();
        if (rect === undefined) throw new Error(`no element for ${id}`);
        return [id, { left: rect.left, right: rect.right, width: rect.width }];
      }),
    ),
  );
  const { actions, remember, submit } = rects as Record<
    string,
    { left: number; right: number; width: number }
  >;
  console.log(`measured px: ${JSON.stringify(rects)}`);

  // card is width: 400px (content box), and actions stretches across it.
  expect(actions?.width).toBe(400);
  // submit (fill) starts after remember (hug) + the 8px gap and ends at the row's right edge.
  expect(remember?.width).toBeGreaterThan(0);
  expect(submit?.left).toBeCloseTo((remember?.right ?? 0) + 8, 1);
  expect(submit?.right).toBeCloseTo(actions?.right ?? 0, 1);
  expect(submit?.width).toBeCloseTo((actions?.width ?? 0) - (remember?.width ?? 0) - 8, 1);
});

test('hover at tablet width wins over the tablet fill of a row child', async ({ page }) => {
  // base width 200, tablet fill (flex: 1 1 0), hover width 300: at 900px the
  // hover must give 300px, not lose to the tablet flex-basis: 0.
  const doc = docOf([
    node('root', { layout: row(), style: { width: 'fill' }, children: ['item'] }),
    node('item', {
      style: { width: 200, height: 40, background: '#2563eb' },
      responsive: { tablet: { width: 'fill' } },
      states: { hover: { width: 300 } },
    }),
  ]);
  await render(page, doc, 900, BASE_CSS);
  const before = await widthOf(page, 'item');
  // Near the left edge: at the centre of the wide item the pointer would fall
  // outside it once hover shrinks it to 300px.
  await page.hover('[data-id="item"]', { position: { x: 10, y: 10 } });
  const hovered = await widthOf(page, 'item');
  console.log(`measured px at 900px: before hover ${before}, on hover ${hovered}`);

  expect(before).toBeGreaterThan(300); // tablet fill takes the row
  expect(hovered).toBe(300);
});

test('a grid that is a stack on mobile keeps the stack gap there', async ({ page }) => {
  // The grid's row-gap and column-gap are dropped on mobile; they must not undo gap: 12px.
  const doc = docOf([
    node('root', {
      layout: { mode: 'grid', columns: '1fr 1fr', rowGap: 8, columnGap: 8 },
      responsiveLayout: { mobile: column({ gap: 12 }) },
      children: ['a', 'b'],
    }),
    node('a', { style: { height: 20 } }),
    node('b', { style: { height: 20 } }),
  ]);
  await render(page, doc, 375, BASE_CSS);
  const measured = await page.evaluate(() => {
    const box = (id: string) => document.querySelector(`[data-id="${id}"]`) as HTMLElement;
    return {
      rowGap: getComputedStyle(box('root')).rowGap,
      between: box('b').getBoundingClientRect().top - box('a').getBoundingClientRect().bottom,
    };
  });
  console.log(`measured at 375px: ${JSON.stringify(measured)}`);

  expect(measured.rowGap).toBe('12px');
  expect(measured.between).toBe(12);
});

test('with BASE_CSS a node keeps its width when it has padding', async ({ page }) => {
  const doc = docOf([
    node('box', {
      style: { width: 400, paddingTop: 24, paddingRight: 24, paddingBottom: 24, paddingLeft: 24 },
    }),
  ]);
  await render(page, doc, 1280, BASE_CSS);
  const width = await widthOf(page, 'box');
  console.log(`measured px: width 400 + padding 24 → ${width}`);

  expect(width).toBe(400);
});

test('with BASE_CSS the page has no body margin, so the first node starts at 0,0', async ({
  page,
}) => {
  const doc = docOf([node('box', { style: { width: 400, height: 40 } })]);
  await render(page, doc, 1280, BASE_CSS);
  const box = await page
    .locator('[data-id="box"]')
    .evaluate((el) => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y }));
  const body = await page.evaluate(() => {
    const style = getComputedStyle(document.body);
    return { margin: style.margin, background: style.backgroundColor, font: style.fontFamily };
  });
  console.log(`measured: box at ${JSON.stringify(box)}, body ${JSON.stringify(body)}`);

  expect(box).toEqual({ x: 0, y: 0 });
  expect(body).toEqual({
    margin: '0px',
    background: 'rgb(255, 255, 255)',
    font: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  });
});

test('without BASE_CSS the browser default body margin (8px) moves the node', async ({ page }) => {
  const doc = docOf([node('box', { style: { width: 400, height: 40 } })]);
  await render(page, doc, 1280);
  const y = await page.locator('[data-id="box"]').evaluate((el) => el.getBoundingClientRect().y);

  expect(y).toBe(8);
});
