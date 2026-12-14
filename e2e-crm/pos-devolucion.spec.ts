import { expect, test } from '@playwright/test';
import { expectCommitted, expectInvoice, fixture, openCheckout, snapshot } from './pos-fixtures';

test('devolución fiscal real conserva cupo, revierte puntos y CDP del cliente', async ({ page }) => {
  const before = await snapshot('refund');
  expect(before).toMatchObject({ ventas: [], usos: [], puntos: [], devoluciones: [], cupon: { vecesUsado: 0 } });
  const dialog = await openCheckout(page, 'E2E CRM devolucion');
  await dialog.getByLabel('Código de cupón').fill(fixture('refund').codigo);
  await dialog.getByRole('button', { name: 'Validar cupón' }).click();
  await expect(dialog.getByRole('status')).toContainText(/Descuento de cupón:.*15,00/);
  await dialog.locator('#monto-recibido').fill('200');
  await dialog.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expectInvoice(page);
  await expectCommitted('refund');
  const compra = await snapshot('refund');

  await page.goto('/busy/sales');
  await page.getByRole('button', { name: 'Devolver venta ' + compra.ventas[0].ventaId, exact: true }).click({ timeout: 90_000 });
  const devolver = page.getByRole('dialog', { name: 'Devolver mercancía' });
  await devolver.getByRole('spinbutton', { name: /Cantidad a devolver de E2E Aceite/ }).fill('1');
  await devolver.getByLabel('Motivo').fill('Devolución E2E aislada');
  await expect(devolver.getByText(/Total a devolver:/)).toContainText(/135,00/);
  await devolver.getByRole('button', { name: 'Registrar devolución' }).click();
  await expect(devolver).not.toBeVisible({ timeout: 90_000 });
  const final = await snapshot('refund');
  expect(final.ventas).toHaveLength(1);
  expect(final.ventas[0]).toMatchObject({ cdpImporteRevertido: 135, cdpFrecuenciaRevertida: true, total: 135 });
  expect(final.devoluciones).toEqual([{ total: 135, estado: 'REGISTRADA', montoSaldoFavor: 135,
    facturaNotaCredito: { total: '135', tipoDocumento: 'NOTA_CREDITO' } }]);
  expect(final.puntos).toHaveLength(2);
  expect(final.puntos).toContainEqual({ referenciaId: compra.ventas[0].ventaId, puntos: -1, saldoAcumulado: 0, tipo: 'REVERSO_COMPRA' });
  expect(final.perfil).toEqual({ saldoPuntos: 0, puntosGanados: 1 });
  expect(final.cliente).toEqual({ totalComprado: 0, cantidadCompras: 0 });
  expect(final.usos).toEqual(compra.usos);
  expect(final.cupon).toEqual({ vecesUsado: 1 });
});
