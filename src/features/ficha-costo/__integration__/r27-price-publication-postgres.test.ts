import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import type { AuthenticatedUser } from '@/lib/auth-middleware'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { calcularCostoSimpleInterno } from '../lib/cost-calc-server'
import { createListaPrecioAction, updateListaPrecioAction } from '@/features/listas-precios/actions'
import { aplicarPrecioSugeridoAction } from '../actions-plantilla'
import * as history from '@/lib/cost-history-utils'

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }))
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const prefix = 'r27-pricing-' + randomUUID()
let tenantId: string
let productId: string
let vendorId: string
let templateId: string

beforeAll(async () => {
  assertDisposableDatabase(process.env)
  const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity[0], process.env)
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId
  vendorId = (await prisma.vendor.create({ data: { tenantId, nombre: prefix } })).vendorId
  const categoriaId = (await prisma.categoria.create({ data: { tenantId, nombre: prefix } })).catId
  const almacenId = (await prisma.almacen.create({ data: { tenantId, nombre: prefix } })).almacenId
  productId = (await prisma.producto.create({ data: {
    tenantId, nombre: prefix, precioCosto: 100, precioVenta: 120, stock: 0, categoriaId, almacenId,
  } })).id
  auth.user = {
    userId: prefix, name: prefix, email: prefix + '@test.local', isActive: true,
    tenantId, tenantRole: 'manager', role: 'regularUser',
    planFeatures: { 'ficha-costo': true, 'ficha-costo-bulk': true, 'listas-precios': true, productos: true },
  }
})

afterAll(async () => {
  if (tenantId) {
    await prisma.productoCostSheetTemplate.deleteMany({ where: { tenantId } })
    await prisma.compraDocumentoItem.deleteMany({ where: { tenantId } })
    await prisma.compraDocumento.deleteMany({ where: { tenantId } })
    await prisma.gastoCompra.deleteMany({ where: { tenantId } })
    await prisma.listaPrecio.deleteMany({ where: { tenantId } })
    await prisma.producto.deleteMany({ where: { tenantId } })
    await prisma.categoria.deleteMany({ where: { tenantId } })
    await prisma.almacen.deleteMany({ where: { tenantId } })
    await prisma.vendor.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { tenantId } })
  }
  auth.user = null
  await prisma.$disconnect()
})

async function purchase(estado: string, unitCost: number, withPrincipal = false) {
  const doc = await prisma.compraDocumento.create({ data: {
    tenantId, proveedorId: vendorId, estado, total: unitCost, formaPago: 'PAGO_COMPLETO', moneda: 'CUP',
  } })
  await prisma.compraDocumentoItem.create({ data: {
    tenantId, productoId: productId, compraDocumentoId: doc.compraDocumentoId,
    cantidad: 1, precioUnitario: unitCost, totalLinea: unitCost,
  } })
  if (withPrincipal) {
    const expense = await prisma.gastoCompra.create({ data: {
      tenantId, productoId: productId, vendorId, cantidad: 1, precioUnitario: unitCost, total: unitCost,
      descripcion: `Compra #${doc.compraDocumentoId}`,
    } })
    await prisma.compraDocumento.update({ where: { compraDocumentoId: doc.compraDocumentoId }, data: { gastoCompraId: expense.gastoCompraId } })
  }
}

it('#155 costo de documento con vínculo de principal pagado no se duplica', async () => {
  await purchase('PAGADA', 100, true)
  expect((await calcularCostoSimpleInterno(productId, tenantId)).cpp).toBe(100)
})

it('#156 documento anulado no participa en CPP', async () => {
  await prisma.compraDocumento.updateMany({ where: { tenantId }, data: { gastoCompraId: null } })
  await purchase('ANULADA', 300)
  expect((await calcularCostoSimpleInterno(productId, tenantId)).cpp).toBe(100)
})

it('#159 una falla de evidencia revierte el precio en PostgreSQL', async () => {
  templateId = (await prisma.productoCostSheetTemplate.create({ data: {
    tenantId, productoId: productId, nombre: prefix, costoMateriales: 100, precioSugerido: 143,
    margenObjetivo: 0.3, esActiva: true, createdById: prefix,
  } })).id
  const failure = vi.spyOn(history, 'recordCostChange').mockRejectedValue(new Error('R27 history failpoint'))
  try {
    expect((await aplicarPrecioSugeridoAction({ plantillaId: templateId, productoId: productId })).success).toBe(false)
    expect((await prisma.producto.findUniqueOrThrow({ where: { id: productId } })).precioVenta).toBe(120)
  } finally {
    failure.mockRestore()
  }
})

it('#160 concurrentes create y update nunca dejan dos default', async () => {
  await prisma.listaPrecio.create({ data: { tenantId, nombre: 'Old', esDefault: true } })
  const other = await prisma.listaPrecio.create({ data: { tenantId, nombre: 'Other' } })
  const realUpdateMany = prisma.listaPrecio.updateMany.bind(prisma.listaPrecio)
  let arrived = 0
  let unblock!: () => void
  const barrier = new Promise<void>(resolve => { unblock = resolve })
  // Solo la implementación anterior hace el clear fuera de una transacción.
  // En RED, forzamos que ambos clears reales acaben antes de sus escrituras.
  const hook = vi.spyOn(prisma.listaPrecio, 'updateMany').mockImplementation((async (args: Parameters<typeof realUpdateMany>[0]) => {
    const result = await realUpdateMany(args)
    arrived++
    if (arrived === 2) unblock()
    await barrier
    return result
  }) as typeof realUpdateMany)
  try {
    const results = await Promise.all([
      createListaPrecioAction({ nombre: 'New', esDefault: true }),
      updateListaPrecioAction({ id: other.id, esDefault: true }),
    ])
    expect(results.some(r => r.success)).toBe(true)
    expect(await prisma.listaPrecio.count({ where: { tenantId, esDefault: true } })).toBe(1)
  } finally {
    hook.mockRestore()
  }
})
