import { expect, test } from '@playwright/test';
import { loginLocal } from './local-session';

test('la sesión local permite abrir una página protegida después de recargar', async ({ page }) => {
  await loginLocal({ page });
  await page.goto('/busy/sales');
  await expect(page.getByRole('heading', { name: 'Ventas', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ventas', exact: true })).toBeVisible();
});
