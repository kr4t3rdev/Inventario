import { test, expect } from '@playwright/test'
import { loginLocal } from './local-session'
import { expectSalesOutcome } from './sales-outcome'

test.beforeEach(loginLocal)

/**
 * E2E del ciclo de vida de pedidos de venta (PVE):
 * nuevo pedido → entregar → facturar, con badges PEDIDO → ENTREGADA → FACTURADA.
 *
 * La licencia de prueba local incluye ventas-pedidos.
 */

test.describe('Pedidos de venta: ciclo de estados (E2E)', () => {
	test.setTimeout(180_000)

	test('flujo completo: pedido → entregada → facturada', async ({ page }) => {
		await page.goto('/busy/sales')
		await expect(page.getByRole('heading', { name: 'Ventas' })).toBeVisible()

		const botonNuevoPedido = page.getByRole('button', { name: /nuevo pedido/i })
		await expect(botonNuevoPedido).toBeVisible()

		// ── Crear pedido ──
		await botonNuevoPedido.click()
		await expect(page.getByRole('dialog', { name: 'Nuevo pedido' })).toBeVisible()

		await page.locator('#pedido-pv').click()
		await page.getByRole('option', { name: 'E2E Punto de Venta' }).click()
		await page.locator('#pedido-cliente').click()
		await page.getByRole('option', { name: 'E2E Cliente Lista' }).click()

		await page.getByRole('button', { name: 'Agregar' }).click()
		await page.getByRole('dialog').getByRole('combobox').filter({ hasText: 'Producto' }).click()
		await page.getByRole('option', { name: /E2E Aceite Volumen/ }).click()

		await page.getByRole('button', { name: 'Crear pedido' }).click()
		await expect(page.getByText('Pedido creado', { exact: false })).toBeVisible({
			timeout: 15_000,
		})

		// ── Badge PEDIDO en la tabla (filtro por estado) ──
		await page.getByLabel('Filtrar por estado').selectOption('PEDIDO')
		await expect(page.getByRole('table').getByText('Pedido', { exact: true }).first()).toBeVisible()

		// ── Entregar ──
		const botonEntregar = page.locator('button[aria-label^="Entregar pedido"]').first()
		await expect(botonEntregar).toBeVisible({ timeout: 10_000 })
		await botonEntregar.click()
		await expect(page.getByText('Pedido entregado', { exact: false })).toBeVisible({
			timeout: 15_000,
		})

		await page.getByLabel('Filtrar por estado').selectOption('ENTREGADA')
		await expect(page.getByRole('table').getByText('Entregada', { exact: true }).first()).toBeVisible()

		// ── Facturar ──
		const botonFacturar = page.locator('button[aria-label^="Facturar venta"]').first()
		await expect(botonFacturar).toBeVisible({ timeout: 10_000 })
		await botonFacturar.click()
		await expect(page.getByText('Facturar pedido')).toBeVisible()
		await page.getByRole('button', { name: 'Facturar', exact: true }).click()
		await expectSalesOutcome(page, page.getByText('Pedido facturado', { exact: false }), 15_000)

		await page.getByLabel('Filtrar por estado').selectOption('FACTURADA')
		await expect(page.getByRole('table').getByText('Facturada', { exact: true }).first()).toBeVisible()
	})
})
