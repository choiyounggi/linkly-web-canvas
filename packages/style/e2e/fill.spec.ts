// Loads the login fixture's compiled CSS into a real browser and measures the
// layout, so the check is on what Chromium does with the CSS, not on its text.
import type { CanvasDocument, NodeId } from '@linkly/ir';
import { expect, test } from '@playwright/test';
import { compileDocumentCss, tokensToCss } from '../src/index';
import { loginDocument } from '../src/test-helpers';

const classNameFor = (id: NodeId) => `lc-${id}`;

/** Every node as a <div> (text nodes carry their text), nested as in the tree. */
function markup(doc: CanvasDocument, id: NodeId): string {
  const node = doc.nodes[id];
  if (node === undefined) throw new Error(`node ${id} does not exist`);
  const inner = node.text ?? node.children.map((child) => markup(doc, child)).join('');
  return `<div class="${classNameFor(id)}" data-id="${id}">${inner}</div>`;
}

test('a fill child in a stack row takes the space its siblings leave', async ({ page }) => {
  const doc = loginDocument();
  const root = doc.pages['page']?.root as NodeId;
  const css = `${tokensToCss(doc.tokens)}\n\n${compileDocumentCss(doc, { classNameFor })}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setContent(
    `<!doctype html><html><head><style>${css}</style></head><body>${markup(doc, root)}</body></html>`,
  );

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
