import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

// The code tab and the zip export against the real editor (5173), API (3100)
// and canvas runtime (5174). The code is generated in a Web Worker.
// window.__linklyStore and window.__linklySelectionStore exist only in dev builds.
interface DevNode {
  id: string;
  kind: string;
  children: string[];
  [key: string]: unknown;
}
interface DevDoc {
  pages: Record<string, { root: string }>;
  nodes: Record<string, DevNode>;
}
type DevWindow = Window & {
  __linklyStore?: {
    getState: () => {
      doc: DevDoc;
      dispatch: (op: unknown) => { ok: boolean };
    };
  };
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklySelectionStore?: {
    getState: () => { selected: string[]; select: (ids: string[]) => void };
  };
  __longTasks?: number[];
};

/** Where the downloaded zip goes: the worktree's .claude/tmp (gitignored). */
const DOWNLOADS = fileURLToPath(new URL('../../../.claude/tmp/codeview-e2e/', import.meta.url));

const content = (page: Page) => page.getByTestId('codeview-content');
const tab = (page: Page, name: string) => page.getByRole('tab', { name });

async function openEditor(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status), {
      timeout: 10_000,
    })
    .toBe('ready');
  // The project has loaded (zip export is allowed only then): a node put in now is not replaced.
  await expect(page.getByRole('button', { name: 'zip 내보내기' })).toBeEnabled({ timeout: 10_000 });
}

/** Puts a pack instance first under the page root; true when the store took it. */
const insertInstance = (page: Page, id: string, name: string, props: Record<string, unknown>) =>
  page.evaluate(
    ({ id, name, props }) => {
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
            component: { source: 'pack', pack: '@linkly/ui-kit', name },
            props,
            layout: { mode: 'none' },
            style: {},
            children: [],
          },
        ],
      }).ok;
    },
    { id, name, props },
  );

test('a label edited in the property panel shows in the page view file within 1 s', async ({
  page,
}) => {
  const BUTTON = 'n_e2ecode001';
  await openEditor(page);
  expect(await insertInstance(page, BUTTON, 'Button', { label: 'Before' })).toBe(true);

  // The first generation also starts the Worker; wait for it outside the timed part.
  await tab(page, '코드').click();
  await expect(content(page)).toHaveAttribute('data-path', /\.view\.tsx$/, { timeout: 30_000 });
  await expect(content(page)).toContainText('label="Before"');

  await tab(page, '속성').click();
  await page.evaluate(
    (id) => (window as DevWindow).__linklySelectionStore!.getState().select([id]),
    BUTTON,
  );
  const label = page.locator('[data-testid="inspector-field"][data-field="props.label"] input');
  await label.fill('After');
  // Timed in the page: from the Enter that commits the label to the first frame the code shows it.
  const elapsed = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let started = 0;
        window.addEventListener(
          'keydown',
          (event) => {
            if (event.key === 'Enter') started = performance.now();
          },
          { capture: true, once: true },
        );
        const check = () => {
          const code = document.querySelector('[data-testid="codeview-content"]');
          if (started > 0 && code?.textContent?.includes('label="After"')) {
            resolve(performance.now() - started);
          } else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );
  await label.press('Enter');
  await tab(page, '코드').click();
  await expect(content(page)).toContainText('label="After"', { timeout: 5000 });
  const ms = await elapsed;
  console.log(`code view updated ${Math.round(ms)} ms after the label edit`);
  expect(ms).toBeLessThan(1000);
  await expect(content(page)).toHaveAttribute('data-path', /\.view\.tsx$/);
});

test('a component the registry does not have: the error names the node and selects it', async ({
  page,
}) => {
  const GHOST = 'n_e2ecode002';
  await openEditor(page);
  await tab(page, '코드').click();
  await expect(content(page)).toBeVisible({ timeout: 30_000 });

  expect(await insertInstance(page, GHOST, 'NoSuchWidget', {})).toBe(true);
  const error = page.getByTestId('codeview-error');
  await expect(error).toBeVisible({ timeout: 5000 });
  await expect(error).toContainText('NoSuchWidget');
  await expect(page.getByTestId('codeview-error-node')).toHaveText('원인 노드: NoSuchWidget');
  // The result from before the error stays, marked as such.
  await expect(page.getByTestId('codeview-previous')).toHaveText('이전 결과');
  await expect(content(page)).toBeVisible();

  await error.getByRole('button', { name: '캔버스에서 선택' }).click();
  expect(
    await page.evaluate(() => (window as DevWindow).__linklySelectionStore!.getState().selected),
  ).toEqual([GHOST]);
});

test('with 2000 nodes, editing a text while the code tab is open makes no main-thread task of 200 ms or more', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openEditor(page);
  const COUNT = 2000;
  // One insert (saved like any edit): a stack holding styled texts (even numbers) and ui-kit
  // Buttons (odd), so the page has COUNT nodes.
  const inserted = await page.evaluate((count) => {
    const store = (window as DevWindow).__linklyStore!.getState();
    const root = Object.values(store.doc.pages)[0]!.root;
    const texts = Array.from({ length: count - 2 }, (_, index) => {
      const n = index + 1;
      const id = `n_e2ebig${String(n).padStart(4, '0')}`;
      return n % 2 === 0
        ? {
            id,
            kind: 'text',
            text: `row ${n}`,
            props: {},
            layout: { mode: 'none' },
            style: { color: '#1f2937', fontSize: 14, paddingTop: 4 },
            children: [],
          }
        : {
            id,
            kind: 'instance',
            component: { source: 'pack', pack: '@linkly/ui-kit', name: 'Button' },
            props: { label: `button ${n}` },
            layout: { mode: 'none' },
            style: { width: 120 },
            children: [],
          };
    });
    const stack = {
      id: 'n_e2ebigroot',
      kind: 'frame',
      props: {},
      layout: {
        mode: 'stack',
        direction: 'column',
        gap: 0,
        align: 'start',
        justify: 'start',
        wrap: false,
      },
      style: {},
      children: texts.map((t) => t.id),
    };
    return store.dispatch({ t: 'insert', parent: root, index: 0, nodes: [stack, ...texts] }).ok;
  }, COUNT);
  expect(inserted).toBe(true);
  expect(
    await page.evaluate(
      () => Object.keys((window as DevWindow).__linklyStore!.getState().doc.nodes).length,
    ),
  ).toBe(COUNT);

  await tab(page, '코드').click();
  await expect(content(page)).toContainText(`row ${COUNT - 2}`, { timeout: 60_000 });
  // Let the first generation's rendering settle before measuring.
  await page.waitForTimeout(1000);

  await page.evaluate(() => {
    const w = window as DevWindow;
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__longTasks!.push(entry.duration);
    }).observe({ type: 'longtask' });
  });
  expect(
    await page.evaluate(
      () =>
        (window as DevWindow).__linklyStore!.getState().dispatch({
          t: 'setText',
          id: 'n_e2ebig1000',
          text: 'edited row',
        }).ok,
    ),
  ).toBe(true);
  await expect(content(page)).toContainText('edited row', { timeout: 60_000 });
  await page.waitForTimeout(500);

  const tasks = await page.evaluate(() => (window as DevWindow).__longTasks ?? []);
  console.log(
    `long tasks after the edit: ${tasks.length}, longest ${Math.round(Math.max(0, ...tasks))} ms`,
  );
  expect(tasks.filter((duration) => duration >= 200)).toEqual([]);
});

test('zip 내보내기 downloads linkly-app.zip with linkly-app/package.json inside', async ({
  page,
}) => {
  await openEditor(page);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('button', { name: 'zip 내보내기' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('linkly-app.zip');
  mkdirSync(DOWNLOADS, { recursive: true });
  const path = `${DOWNLOADS}linkly-app.zip`;
  await download.saveAs(path);
  expect(statSync(path).size).toBeGreaterThan(0);

  const entries = unzipSync(new Uint8Array(readFileSync(path)));
  expect(Object.keys(entries)).toContain('linkly-app/package.json');
  expect(Object.keys(entries).every((name) => name.startsWith('linkly-app/'))).toBe(true);
  const pkg = JSON.parse(strFromU8(entries['linkly-app/package.json']!)) as {
    dependencies: Record<string, string>;
  };
  expect(pkg.dependencies['react']).toBeDefined();
  await expect(page.getByRole('button', { name: 'zip 내보내기' })).toBeEnabled();
});
