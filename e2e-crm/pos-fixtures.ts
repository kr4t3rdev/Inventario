import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { E2EFixtureOwnership } from '../scripts/seed-e2e-user';
import { assertDisposableDatabase } from '../scripts/ci/disposable-database.cjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { snapshotCrmScenario } from '../scripts/crm-e2e-snapshot';

type CrmFixtures = NonNullable<E2EFixtureOwnership['fixtures']['crm']>;
type Scenario = 'valid' | 'retry' | 'refund' | 'cashback';

export function fixture(scenario: Scenario) {
  const ownership = JSON.parse(readFileSync('test-results/e2e-fixture-ownership.json', 'utf8')) as E2EFixtureOwnership;
  const crm: CrmFixtures | undefined = ownership.fixtures.crm;
  if (!crm || process.env.E2E_CRM_FIXTURES !== '1') throw new Error('CRM fixtures not seeded.');
  return { tenantId: ownership.tenantId, ...crm[scenario], programaId: crm.programaId };
}

export async function snapshot(scenario: Scenario) {
  assertDisposableDatabase(process.env);
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', 'tsx', 'scripts/crm-e2e-snapshot-runner.mjs', scenario,
    JSON.stringify(fixture(scenario)),
  ], { cwd: process.cwd(), maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout) as Awaited<ReturnType<typeof snapshotCrmScenario>>;
}

export async function openCheckout(page: Page, name: string) {
  const email = process.env.E2E_USER_EMAIL;
  const password = process.env.E2E_USER_PASSWORD;
  if (!email || !password) throw new Error('Missing disposable E2E credentials.');
  await page.goto('/login');
  const status = await page.evaluate(async (credentials) => {
    const response = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    return response.status;
  }, { email, password });
  expect(status).toBe(200);
  await page.goto('/busy/sales/new');
  await page.getByRole('combobox').filter({ hasText: 'Seleccionar punto de venta' }).click();
  await page.getByRole('option', { name: 'E2E Punto de Venta' }).click();
  await expect(page.getByText('Turno activo', { exact: true })).toBeVisible({ timeout: 90_000 });
  await page.getByPlaceholder('Buscar productos...').fill('E2E Aceite');
  await page.getByRole('button', { name: 'Vista de lista', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar E2E Aceite Volumen 1L al carrito' }).click();
  await page.getByRole('button', { name: 'Crear venta y factura' }).click();
  await page.getByRole('combobox').filter({ hasText: 'Elige un cliente' }).click();
  await page.getByRole('option', { name, exact: true }).click();
  // The client selection triggers the real price fetch; await the resolved cart price.
  await expect(page.getByText('$150.00', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar y facturar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cobrar venta' });
  await expect(dialog).toContainText(/Total a cobrar:\s*150,00\s*CUP/);
  return dialog;
}

/** @description Allow cold Next.js route compilation, requiring real invoice navigation. */
export async function expectInvoice(page: Page) {
  await expect(page).toHaveURL(/\/busy\/invoice\/print\?id=/, { timeout: 120_000 });
  await expect(page.getByRole('heading', { name: 'FACTURA' })).toBeVisible({ timeout: 120_000 });
}

export async function expectCommitted(scenario: Scenario) {
  const state = await snapshot(scenario);
  expect(state.ventas).toHaveLength(1);
  const venta = state.ventas[0];
  expect(venta).toMatchObject({ total: 135, descuento: 15, montoEfectivo: 135, cdpCompraProcesada: true, estado: 'FACTURADA' });
  expect(state.usos).toEqual([{ clienteId: fixture(scenario).clienteId, ventaId: venta.ventaId, descuentoAplicado: 15, canal: 'POS' }]);
  expect(state.cupon).toEqual({ vecesUsado: 1 });
  expect(state.puntos).toEqual([{ referenciaId: venta.ventaId, puntos: 1, saldoAcumulado: 1, tipo: 'COMPRA' }]);
  expect(state.cliente).toEqual({ totalComprado: 135, cantidadCompras: 1 });
}
