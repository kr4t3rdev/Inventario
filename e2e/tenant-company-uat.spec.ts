import { execFile } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { loginLocal } from './local-session'

const run = promisify(execFile)

/** Use the reviewed ordinary fixture in the existing disposable CI job.
 * No change to its role, login flow, the original global fixture or the original tests.
 */
async function ownCompany(page: Page, testInfo: TestInfo) {
  if (process.env.ALLOW_DISPOSABLE_TEST_DB !== '1' || process.env.E2E_RETAIN_FIXTURES !== '1') {
    throw new Error('UAT requiere el PostgreSQL desechable del workflow Integration manual.')
  }
  const manifest = testInfo.outputPath('company-fixture-ownership.json')
  await mkdir(dirname(manifest), { recursive: true })
  try {
    await run(process.execPath, ['--import', 'tsx', 'scripts/e2e-seed-runner.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, E2E_SEED_COMMAND: 'run', E2E_SEED_OUTPUT: manifest },
    })
  } catch {
    throw new Error('No se pudo preparar la fixture sintética de empresa con el seed estándar.')
  }
  const ownership = JSON.parse(await readFile(manifest, 'utf8'))
  const previousEmail = process.env.E2E_USER_EMAIL
  const previousPassword = process.env.E2E_USER_PASSWORD
  try {
    process.env.E2E_USER_EMAIL = ownership.email
    process.env.E2E_USER_PASSWORD = process.env.E2E_TEST_PASSWORD
    await loginLocal({ page })
  } finally {
    if (previousEmail === undefined) delete process.env.E2E_USER_EMAIL
    else process.env.E2E_USER_EMAIL = previousEmail
    if (previousPassword === undefined) delete process.env.E2E_USER_PASSWORD
    else process.env.E2E_USER_PASSWORD = previousPassword
  }
  await page.goto('/busy/sales')
  await expect(page.getByRole('heading', { name: 'Ventas' })).toBeVisible()
  await expect(page.getByText('No hay ventas registradas.')).toBeVisible()
}

async function draftOrder(page: Page, quantity: number) {
  await page.getByRole('button', { name: /nuevo pedido/i }).click()
  const dialog = page.getByRole('dialog', { name: 'Nuevo pedido' })
  await expect(dialog).toBeVisible()
  await page.locator('#pedido-pv').click()
  await page.getByRole('option', { name: 'E2E Punto de Venta' }).click()
  await page.locator('#pedido-cliente').click()
  await page.getByRole('option', { name: 'E2E Cliente Lista' }).click()
  await dialog.getByRole('button', { name: 'Agregar' }).click()
  await dialog.getByRole('combobox').filter({ hasText: 'Producto' }).click()
  await page.getByRole('option', { name: /E2E Aceite Volumen/ }).click()
  await dialog.getByRole('spinbutton', { name: 'Cantidad del producto 1' }).fill(String(quantity))
  return dialog
}

test.describe('UAT de empresas sintéticas: operación ordinaria de ventas', () => {
  test.setTimeout(180_000)

  for (const [company, quantity, total] of [['A', 1, '150'], ['B', 2, '300']] as const) {
    test(`empresa ${company}: pedido propio persiste con cantidad y total esperado`, async ({ page }, testInfo) => {
      await ownCompany(page, testInfo)
      const dialog = await draftOrder(page, quantity)
      const marker = `UAT Empresa ${company} — pedido ${quantity}`
      await dialog.getByPlaceholder('Observaciones (opcional)').fill(marker)
      const totalCard = dialog.getByText('Total del pedido', { exact: true }).locator('..')
      await expect(totalCard.getByText(new RegExp(`${total}[,.]00`))).toBeVisible()
      await dialog.getByRole('button', { name: 'Crear pedido' }).click()
      await expect(page.getByText('Pedido creado', { exact: false })).toBeVisible({ timeout: 15_000 })
      await page.reload()
      await page.getByLabel('Filtrar por estado').selectOption('PEDIDO')
      const row = page.getByRole('row').filter({ hasText: marker })
      await expect(row).toHaveCount(1)
      await expect(row.getByText('Pedido', { exact: true })).toBeVisible()
      await expect(row.getByRole('cell', { name: String(quantity), exact: true })).toBeVisible()
      await expect(row.getByText(new RegExp(`${total}[,.]00`))).toBeVisible()
    })
  }

  test('empresa C: lectura vacía y consulta del catálogo sin crear pedido', async ({ page }, testInfo) => {
    await ownCompany(page, testInfo)
    const dialog = await draftOrder(page, 1)
    await expect(dialog.getByText('Total del pedido')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect(dialog).not.toBeVisible()
    await page.reload()
    await expect(page.getByText('No hay ventas registradas.')).toBeVisible()
  })
})
