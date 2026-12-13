import { expect, test } from '@playwright/test';
import { expectCommitted, fixture, openCheckout, snapshot } from './pos-fixtures';

test('cotiza cupón visible y persiste una venta neta con uso, puntos y CDP', async ({ page }) => {
  const before = await snapshot('valid');
  expect(before).toMatchObject({ ventas: [], usos: [], puntos: [], cupon: { vecesUsado: 0 } });
  const dialog = await openCheckout(page, 'E2E CRM valido');
  await expect(dialog.getByLabel('Código de cupón')).toBeVisible();
  await dialog.getByLabel('Código de cupón').fill(fixture('valid').codigo);
  await dialog.getByRole('button', { name: 'Validar cupón' }).click();
  await expect(dialog.getByRole('status')).toContainText(/Descuento de cupón:.*15,00/);
  await expect(dialog).toContainText(/Total a cobrar:\s*135,00\s*CUP/);
  expect(await snapshot('valid')).toEqual(before);
  await dialog.locator('#monto-recibido').fill('200');
  await dialog.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'FACTURA' })).toBeVisible({ timeout: 30_000 });
  await expectCommitted('valid');
});
