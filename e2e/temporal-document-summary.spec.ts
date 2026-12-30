import { expect, test } from '@playwright/test';
import { loginLocal } from './local-session';

test.beforeEach(loginLocal);

test('consulta documental por fechas civiles, monedas y evidencia acreditada', async ({ page }) => {
  await page.goto('/busy/reportes/horario-ventas');
  const panel = page.getByRole('region', { name: 'Consulta documental por fechas' });
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const summary = panel.getByRole('region', { name: 'Resumen documental temporal' });

  await panel.getByLabel('Desde').fill('2020-01-11');
  await panel.getByLabel('Hasta (fin excluido)').fill('2020-01-14');
  await panel.getByRole('button', { name: 'Consultar resumen documental' }).click();

  await expect(summary).toBeVisible({ timeout: 20_000 });
  await expect(summary.getByText('Cobertura del período no certificada')).toBeVisible();
  await expect(summary.getByText('Ventas documentadas', { exact: true }).locator('..')).toHaveText(/Ventas documentadas\s*2/);
  await expect(summary.getByText('Devoluciones documentadas', { exact: true }).locator('..')).toHaveText(/Devoluciones documentadas\s*1/);
  const dates = summary.getByRole('table', { name: 'Fechas observadas' });
  await expect(dates.getByRole('row').filter({ hasText: '2020-01-11' })).toHaveText(/2020-01-11\s*1\s*N\/D/);
  await expect(dates.getByRole('row').filter({ hasText: '2020-01-12' })).toHaveText(/2020-01-12\s*1\s*N\/D/);
  await expect(dates.getByRole('row').filter({ hasText: '2020-01-13' })).toHaveText(/2020-01-13\s*N\/D\s*1/);

  const cup = summary.getByRole('region', { name: 'Moneda original CUP' });
  const usd = summary.getByRole('region', { name: 'Moneda original USD' });
  const functional = summary.getByRole('region', { name: 'Moneda funcional CUP' });
  await expect(cup.getByText('Ventas', { exact: true }).locator('..')).toHaveText(/Ventas\s*25\.00 CUP/);
  await expect(cup.getByText('Devoluciones', { exact: true }).locator('..')).toHaveText(/Devoluciones\s*5\.00 CUP/);
  await expect(cup.getByText('Neto', { exact: true }).locator('..')).toHaveText(/Neto\s*20\.00 CUP/);
  await expect(usd.getByText('Ventas', { exact: true }).locator('..')).toHaveText(/Ventas\s*12\.00 USD/);
  await expect(usd.getByText('Devoluciones', { exact: true }).locator('..')).toHaveText(/Devoluciones\s*0\.00 USD/);
  await expect(functional.getByText('Neto', { exact: true }).locator('..')).toHaveText(/Neto\s*N\/D/);

  // An empty civil interval has no observed documents, not a certified zero amount.
  await panel.getByLabel('Desde').fill('2020-01-15');
  await panel.getByLabel('Hasta (fin excluido)').fill('2020-01-16');
  await panel.getByRole('button', { name: 'Consultar resumen documental' }).click();
  await expect(summary.getByText('Sin fechas documentadas observadas')).toBeVisible({ timeout: 20_000 });
  await expect(summary.getByText('Importes originales: N/D')).toBeVisible();
  await expect(summary.getByText('Valoración funcional: N/D')).toBeVisible();
  await expect(summary.getByText('Cobertura del período no certificada')).toBeVisible();
});
