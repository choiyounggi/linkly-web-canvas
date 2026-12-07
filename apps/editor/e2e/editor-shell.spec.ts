import { expect, test } from '@playwright/test';

test.describe('editor shell', () => {
  test('keeps the left panel collapsed after a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const toggle = page.getByRole('button', { name: '도구 모음 접기' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await toggle.click();
    await expect(page.getByRole('button', { name: '도구 모음 펼치기' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.getByTestId('left-panel')).toHaveCSS('width', '48px');

    await page.reload();
    await expect(page.getByRole('button', { name: '도구 모음 펼치기' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    // The left panel's tabs; the right panel has its own (속성 | 코드).
    const leftTabs = page.getByTestId('left-panel').getByRole('tablist');
    await expect(leftTabs).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(leftTabs).toBeVisible();
    await expect(page.getByTestId('left-panel')).toHaveCSS('width', '260px');
  });

  test('shows the editor at 1280px without scrolling the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    await expect(page.getByTestId('small-screen-notice')).toHaveCount(0);
    await expect(page.getByTestId('canvas-label')).toHaveText('Desktop · 1440px');
    const overflow = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      y: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }));
    expect(overflow).toEqual({ x: 0, y: 0 });
  });

  test('shows only the small-screen notice at 375px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('small-screen-notice')).toBeVisible();
    await expect(page.getByTestId('editor-shell')).toHaveCount(0);
  });

  test('switches exactly at 768px', async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('small-screen-notice')).toBeVisible();

    await page.setViewportSize({ width: 768, height: 800 });
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    await expect(page.getByTestId('small-screen-notice')).toHaveCount(0);
  });

  test('starts expanded when the saved value is not "true"', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('linkly.editor.leftPanelCollapsed', 'garbage');
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: '도구 모음 접기' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});
