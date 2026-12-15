import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  assertDisposableDatabase,
} from '../scripts/ci/disposable-database.cjs';
import type { E2EFixtureOwnership } from '../scripts/seed-e2e-user';

test.describe('CRM — selector de clientes en navegador', () => {
  test.setTimeout(420_000);

  test('busca, selecciona y limpia clientes al cambiar la búsqueda', async ({ page }) => {
    assertDisposableDatabase(process.env);
    const fixture: E2EFixtureOwnership = JSON.parse(
      await readFile('test-results/e2e-fixture-ownership.json', 'utf8'),
    );
    const password = process.env.E2E_USER_PASSWORD;
    const clienteId = fixture.fixtures.crm?.cashback.clienteId;
    if (!password || !clienteId) {
      throw new Error('Ejecuta el seed local con E2E_CRM_FIXTURES=1 y E2E_TEST_PASSWORD.');
    }

    await page.goto('/login');
    const loginStatus = await page.evaluate(async credentials => {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      });
      return response.status;
    }, { email: fixture.email, password });
    expect(loginStatus).toBe(200);

    await page.goto('/busy/fidelizacion/crm');
    await expect(page.getByRole('heading', { name: 'Perfil CDP de clientes' }))
      .toBeVisible({ timeout: 120_000 });

    const perfil = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'Actualizar perfil CDP', exact: true }),
    });
    const selector = perfil.getByLabel('Buscar cliente por nombre');
    await expect(selector).toBeVisible({ timeout: 30_000 });

    await selector.fill('E2E CRM cashback');
    await perfil.getByRole('button', { name: 'Buscar clientes' }).click();
    const resultado = perfil.getByRole('button', {
      name: `E2E CRM cashback · ${clienteId}`,
    });
    await expect(resultado).toBeVisible({ timeout: 30_000 });
    await resultado.click();

    const clienteSeleccionado = perfil.getByLabel('Cliente a actualizar');
    await expect(clienteSeleccionado).toHaveValue(clienteId);
    const guardar = perfil.getByRole('button', { name: 'Guardar dato' });
    await expect(guardar).toBeDisabled();

    await perfil.getByLabel('Nuevo valor').fill('audit@example.invalid');
    await expect(guardar).toBeEnabled();
    await selector.fill('cliente inexistente E2E');
    await expect(clienteSeleccionado).toHaveValue('');
    await expect(perfil.getByLabel('Nuevo valor')).toHaveValue('');
    await expect(guardar).toBeDisabled();
    await perfil.getByRole('button', { name: 'Buscar clientes' }).click();
    await expect(perfil.getByText('No se encontraron clientes.'))
      .toBeVisible({ timeout: 30_000 });
  });
});
