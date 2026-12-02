import { expect, test } from '@playwright/test';

test('editor shows "Linkly Canvas"', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Linkly Canvas' })).toBeVisible();
});
