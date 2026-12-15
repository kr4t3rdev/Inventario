import { expect, test } from '@playwright/test';
import { expectInvoice, fixture, openCheckout, snapshot } from './pos-fixtures';

test('cashback POS real acredita puntos sin descuento y revierte por devolución fiscal', async ({ page }) => {
  const antes = await snapshot('cashback');
  expect(antes).toMatchObject({ ventas: [], usos: [], cashbackUsos: [], puntos: [], eventos: [], facturas: [], conciliaciones: [], cupon: { vecesUsado: 0 } });
  const dialog = await openCheckout(page, 'E2E CRM cashback');
  await dialog.getByLabel('Código de cupón').fill(fixture('cashback').codigo);
  await dialog.getByRole('button', { name: 'Validar cupón' }).click();
  await expect(dialog.getByRole('status')).toContainText('15 puntos estimados de cashback');
  await expect(dialog.getByRole('status')).toContainText('El total se mantiene sin descuento');
  await expect(dialog).toContainText(/Total a cobrar:\s*150,00\s*CUP/);
  expect(await snapshot('cashback')).toEqual(antes);
  await dialog.locator('#monto-recibido').fill('200');
  await dialog.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expectInvoice(page);
  await expect(page.getByText('E2E CRM cashback')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'E2E Aceite Volumen 1L' }).filter({ hasText: '150.00' })).toBeVisible();
  const compra = await snapshot('cashback');
  expect(compra.ventas).toHaveLength(1);
  const venta = compra.ventas[0], uso = compra.cashbackUsos[0];
  expect(venta).toMatchObject({ total: 150, descuento: 0, montoEfectivo: 150, estado: 'FACTURADA', cdpCompraProcesada: true });
  expect(compra.usos).toEqual([{ clienteId: fixture('cashback').clienteId, ventaId: venta.ventaId, descuentoAplicado: 0, canal: 'POS' }]);
  expect(compra.facturas).toEqual([{ ventaId: venta.ventaId, total: 150, descuento: 0 }]);
  expect(compra.conciliaciones).toEqual([{ ventaId: venta.ventaId, monto: 150 }]);
  expect(venta.items).toHaveLength(1);
  expect(compra.cashbackUsos).toMatchObject([{ cashbackPuntos: 15, cashbackProgramaId: fixture('cashback').programaId, cashbackMoneda: 'CUP', cashbackBaseCentavos: 150,
    cashbackRecompensaCentavos: 15, cashbackLineas: [{ ventaItemId: venta.items[0].id, cantidadOriginal: 1, baseElegibleCentavos: 150 }] }]);
  expect(compra.puntos).toEqual(expect.arrayContaining([
    { referenciaId: venta.ventaId, puntos: 1, saldoAcumulado: 1, tipo: 'COMPRA' },
    { referenciaId: uso.usoId, puntos: 15, saldoAcumulado: 16, tipo: 'CASHBACK' },
  ]));
  expect(compra.perfil).toEqual({ saldoPuntos: 16, puntosGanados: 16 });
  expect(compra.cliente).toEqual({ totalComprado: 150, cantidadCompras: 1 });
  expect(compra.eventos).toContainEqual({ tipo: 'cashback_acumulado', datos: { puntos: 15, recompensaCentavos: 15, moneda: 'CUP' }, estado: 'RETENIDO' });
  expect(compra.eventos.map(e => e.tipo)).not.toContain('cupon_redimido');

  await page.goto('/busy/sales');
  await page.getByRole('button', { name: 'Devolver venta ' + venta.ventaId, exact: true }).click({ timeout: 90_000 });
  const devolver = page.getByRole('dialog', { name: 'Devolver mercancía' });
  await devolver.getByRole('spinbutton', { name: /Cantidad a devolver de E2E Aceite/ }).fill('1');
  await devolver.getByLabel('Motivo').fill('Cashback devolución aislada');
  await expect(devolver.getByText(/Total a devolver:/)).toContainText(/150,00/);
  await devolver.getByRole('button', { name: 'Registrar devolución' }).click();
  await expect(devolver).not.toBeVisible({ timeout: 90_000 });
  const final = await snapshot('cashback');
  expect(final.devoluciones).toEqual([{ total: 150, estado: 'REGISTRADA', montoSaldoFavor: 150,
    facturaNotaCredito: { total: '150', tipoDocumento: 'NOTA_CREDITO' } }]);
  expect(final.puntos).toHaveLength(4);
  expect(final.puntos).toContainEqual({ referenciaId: uso.usoId, puntos: -15, saldoAcumulado: 1, tipo: 'REVERSO_CASHBACK' });
  expect(final.puntos).toContainEqual({ referenciaId: venta.ventaId, puntos: -1, saldoAcumulado: 0, tipo: 'REVERSO_COMPRA' });
  expect(final.perfil).toEqual({ saldoPuntos: 0, puntosGanados: 16 });
  expect(final.cliente).toEqual({ totalComprado: 0, cantidadCompras: 0 });
  expect(final.eventos).toContainEqual({ tipo: 'cashback_revertido', datos: { puntos: -15, moneda: 'CUP' }, estado: 'RETENIDO' });
  expect(final.eventos.every(e => e.estado === 'RETENIDO')).toBe(true);
  expect(final.cashbackUsos).toEqual(compra.cashbackUsos);
  expect(final.usos).toEqual(compra.usos);
  expect(final.cupon).toEqual({ vecesUsado: 1 });
});
