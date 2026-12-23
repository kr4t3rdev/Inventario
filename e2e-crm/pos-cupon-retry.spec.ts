import { expect, test } from '@playwright/test';
import { expectCommitted, expectInvoice, fixture, openCheckout, snapshot } from './pos-fixtures';

test('cupón rechazado no escribe y reintentar la cotización confirma una sola venta', async ({ page }) => {
  const before = await snapshot('retry');
  expect(before).toMatchObject({ ventas: [], usos: [], puntos: [], cupon: { vecesUsado: 0 } });
  const dialog = await openCheckout(page, 'E2E CRM reintento');
  const codigo = dialog.getByLabel('Código de cupón');
  const validar = dialog.getByRole('button', { name: 'Validar cupón' });
  const cobrar = dialog.getByRole('button', { name: 'Cobrar', exact: true });
  await dialog.locator('#monto-recibido').fill('200');
  await codigo.fill('E2E-NO-EXISTE');
  await validar.click();
  await expect(dialog.getByRole('alert')).toHaveText('No se pudo aplicar el cupón. Revisa el código o retíralo para continuar');
  await expect(cobrar).toBeDisabled();
  expect(await snapshot('retry')).toEqual(before);

  await dialog.getByRole('button', { name: 'Retirar cupón' }).click();
  await expect(codigo).toHaveValue('');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(await snapshot('retry')).toEqual(before);
  await codigo.fill(fixture('retry').codigo);
  for (let attempt = 0; attempt < 2; attempt++) {
    await validar.click();
    await expect(dialog.getByRole('status')).toContainText(/Descuento de cupón:.*15,00/);
    expect(await snapshot('retry')).toEqual(before);
  }
  await expect(dialog).toContainText(/Total a cobrar:\s*135,00\s*CUP/);
  await cobrar.click({ clickCount: 2 });
  await expectInvoice(page);
  await expectCommitted('retry');
});
