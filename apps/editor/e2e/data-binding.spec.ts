import { expect, test, type Page } from '@playwright/test';

// Events and data (T3.6) against the real editor (5173), API (3100) and canvas
// runtime (5174): a Table from the palette, its columns typed in the rows
// editor (the canvas shows their headers), its rows bound to `users`, example
// data [] (the type comes from the columns) and then one row (the canvas shows
// it), a Button's onClick named onCreate (the view's props declare it) and a
// handler name that is refused. Everything is done through the UI;
// window.__linklyStore (dev builds only) is only read.
interface Doc {
  pages: Record<string, { root: string }>;
  nodes: Record<
    string,
    { props: Record<string, unknown>; events?: Record<string, string>; children: string[] }
  >;
}
type DevWindow = Window & {
  __linklyStore?: { getState: () => { doc: Doc } };
  __linklyCanvasStore?: { getState: () => { status: string } };
  __linklySelectionStore?: { getState: () => { selected: readonly string[] } };
};

const COLUMNS_TYPE = 'Array<{ name: string; email: string; role: string }>';

const docOf = (page: Page) =>
  page.evaluate(
    () => JSON.parse(JSON.stringify((window as DevWindow).__linklyStore!.getState().doc)) as Doc,
  );
const selected = (page: Page) =>
  page.evaluate(() => [
    ...((window as DevWindow).__linklySelectionStore?.getState().selected ?? []),
  ]);
const rootChildren = (doc: Doc) => doc.nodes[Object.values(doc.pages)[0]!.root]!.children;
const canvas = (page: Page) => page.frameLocator('[data-testid="canvas-frame"]');
const field = (page: Page, key: string) =>
  page.locator(`[data-testid="inspector-field"][data-field="${key}"]`);
const rightTab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const content = (page: Page) => page.getByTestId('codeview-content');

/** Puts `entry` (a palette entry id) on the page from the palette; returns the new node's id. */
async function insertFromPalette(page: Page, search: string, entry: string): Promise<string> {
  const before = rootChildren(await docOf(page));
  await page.getByLabel('컴포넌트 검색').fill(search);
  const item = page.locator(`[data-testid="palette-item"][data-entry-id="${entry}"]`);
  await item.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => rootChildren(await docOf(page)).length).toBe(before.length + 1);
  const id = rootChildren(await docOf(page)).find((child) => !before.includes(child))!;
  await expect.poll(() => selected(page)).toEqual([id]);
  return id;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('Table columns typed in the rows editor, rows bound with example data, a Button handler named and a bad one refused', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('저장됨');
  await expect
    .poll(() =>
      page.evaluate(() => (window as DevWindow).__linklyCanvasStore?.getState().status ?? null),
    )
    .toBe('ready');

  // A Table from the palette; three columns typed in the 열 rows editor.
  const table = await insertFromPalette(page, 'Table', '@linkly/ui-kit/Table');
  const columns = field(page, 'props.columns');
  const headers = [
    ['name', '이름'],
    ['email', '메일'],
    ['role', '역할'],
  ] as const;
  for (const [index, [key, header]] of headers.entries()) {
    await columns.getByRole('button', { name: '열 행 추가' }).click();
    // A new row's key is blank until typed: nothing is sent meanwhile.
    await expect(columns.getByRole('alert')).toHaveText('열 키가 비었거나 겹칩니다');
    await columns.getByLabel(`열 ${index + 1}행 key`).fill(key);
    await columns.getByLabel(`열 ${index + 1}행 key`).press('Enter');
    await expect(columns.getByRole('alert')).toHaveCount(0);
    await columns.getByLabel(`열 ${index + 1}행 header`).fill(header);
    await columns.getByLabel(`열 ${index + 1}행 header`).press('Enter');
  }
  await expect
    .poll(async () => (await docOf(page)).nodes[table]!.props['columns'])
    .toEqual(headers.map(([key, header]) => ({ key, header })));
  await expect(canvas(page).locator(`[data-lc-id="${table}"] th`)).toHaveText([
    '이름',
    '메일',
    '역할',
  ]);

  // rows bound to users; example data [] gives the type from the columns.
  const rows = field(page, 'props.rows');
  await rows.getByRole('textbox').fill('users');
  await rows.getByRole('textbox').press('Enter');
  await expect(rows.getByTestId('inspector-chip')).toHaveText(/데이터: users/);
  const sampleBox = rows.getByRole('textbox', { name: '예시 데이터' });
  await sampleBox.fill('[]');
  await rows.getByRole('button', { name: '행 예시 데이터 적용' }).click();
  await expect
    .poll(async () => (await docOf(page)).nodes[table]!.props['rows'])
    .toEqual({ bind: 'users', sample: [] });
  await expect(rows.getByTestId('sample-type')).toHaveText(`생성 타입: ${COLUMNS_TYPE}`);
  await rightTab(page, '코드').click();
  await expect(content(page)).toHaveAttribute('data-path', /\.view\.tsx$/, { timeout: 30_000 });
  await expect(content(page)).toContainText(`users: ${COLUMNS_TYPE};`, { timeout: 10_000 });

  // One example row: the canvas shows it.
  await rightTab(page, '속성').click();
  await sampleBox.fill('[{ "name": "Kim", "email": "kim@example.com", "role": "admin" }]');
  await rows.getByRole('button', { name: '행 예시 데이터 적용' }).click();
  await expect(canvas(page).locator(`[data-lc-id="${table}"] tbody td`)).toHaveText([
    'Kim',
    'kim@example.com',
    'admin',
  ]);

  // A Button: onClick named onCreate shows in the view's props.
  const button = await insertFromPalette(page, 'Button', '@linkly/ui-kit/Button');
  const onClick = field(page, 'props.onClick').getByRole('textbox');
  await onClick.fill('onCreate');
  await onClick.press('Enter');
  await expect
    .poll(async () => (await docOf(page)).nodes[button]!.events)
    .toEqual({ onClick: 'onCreate' });
  await rightTab(page, '코드').click();
  await expect(content(page)).toContainText('onCreate?: () => void;', { timeout: 10_000 });

  // `do it` is not a JS identifier: refused with its sentence, the handler kept.
  await rightTab(page, '속성').click();
  await onClick.fill('do it');
  await onClick.press('Enter');
  await expect(field(page, 'props.onClick')).toContainText(
    '영문자로 시작하는 이름을 입력하세요 (영문자·숫자·_·$)',
  );
  expect((await docOf(page)).nodes[button]!.events).toEqual({ onClick: 'onCreate' });
});
