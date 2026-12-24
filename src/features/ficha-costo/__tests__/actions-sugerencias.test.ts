import { describe, it, expect, vi, beforeEach } from 'vitest'
import { expectActionFailure, expectActionSuccess } from '@/test/action-response'
import type { AuthenticatedUser } from '@/lib/auth-middleware'
import { getSugerenciasPrecioAction, aplicarSugerenciaPrecioAction } from '../actions-sugerencias'
import { ActionError } from '@/lib/server-actions/types'

const { mockRequirePermission, mockRequireFeature } = vi.hoisted(() => ({
  mockRequirePermission: vi.fn(
    (user: { tenantRole?: string }, _key: string, action?: string) => {
      if (user.tenantRole !== 'manager') {
        throw new ActionError(
          `No tienes permisos para ${action ?? 'realizar esta acción'}.`,
          'FORBIDDEN',
        )
      }
      return true
    },
  ),
  mockRequireFeature: vi.fn(),
}))

// La sesion se resuelve dentro del withAction real; solo se fija el usuario.
vi.mock('@/lib/server-actions/get-current-user')
vi.mock('@/lib/prisma', () => ({
  prisma: {
    producto: { findMany: vi.fn(), update: vi.fn() },
    productoCostSheetTemplate: { findFirst: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: vi.fn(() => 'tenant-1'),
  requirePermission: mockRequirePermission,
  requireFeature: mockRequireFeature,
}))
vi.mock('@/lib/cost-history-utils', () => ({
  recordCostChange: vi.fn(() => Promise.resolve({ id: 'h-1', productoId: 'p1' })),
  CostChangeReason: { MANUAL_EDIT: 'MANUAL_EDIT' },
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { getCurrentUser } from '@/lib/server-actions/get-current-user'
import { prisma } from '@/lib/prisma'
import { recordCostChange } from '@/lib/cost-history-utils'

const mockUser: AuthenticatedUser = {
  userId: 'user-1',
  name: 'Usuario Ficha',
  email: 'ficha@test.com',
  isActive: true,
  tenantId: 'tenant-1',
  planFeatures: { 'ficha-costo': true, 'ficha-costo-bulk': true },
  tenantRole: 'manager',
  role: 'admin',
}

describe('getSugerenciasPrecioAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser)
    vi.mocked(prisma.productoCostSheetTemplate.findMany).mockResolvedValue([])
  })

  it('calcula precio sugerido para productos con costo y margen objetivo', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'p1', nombre: 'A', precioCosto: 100, precioVenta: 120 },
      { id: 'p2', nombre: 'B', precioCosto: 200, precioVenta: 240 },
    ] as any)
    vi.mocked(prisma.productoCostSheetTemplate.findFirst).mockResolvedValue(null)

    const data = expectActionSuccess(await getSugerenciasPrecioAction({})).data

    expect(data).toHaveLength(2)
    expect(data[0].precioSugerido).toBe(143) // ceil(100 / 0.70)
    expect(data[1].precioSugerido).toBe(286) // ceil(200 / 0.70)
    expect(data[0].diffPorcentaje).toBeCloseTo(19.17, 1) // (143-120)/120 * 100
  })

  it('usa margenObjetivo de plantilla activa si existe', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'p1', nombre: 'A', precioCosto: 100, precioVenta: 120 },
    ] as any)
    vi.mocked(prisma.productoCostSheetTemplate.findMany).mockResolvedValue([
      { productoId: 'p1', margenObjetivo: 0.40 },
    ] as any)

    const data = expectActionSuccess(await getSugerenciasPrecioAction({})).data

    expect(data[0].precioSugerido).toBe(167) // ceil(100 / 0.60)
  })

  it('excluye productos sin precioCosto', async () => {
    // Prisma filtra por precioCosto > 0, así que solo retorna el válido
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'p2', nombre: 'B', precioCosto: 100, precioVenta: 240 },
    ] as any)
    vi.mocked(prisma.productoCostSheetTemplate.findFirst).mockResolvedValue(null)

    const data = expectActionSuccess(await getSugerenciasPrecioAction({})).data

    expect(data).toHaveLength(1)
    expect(data[0].productoId).toBe('p2')
  })

  it('filtra por tenantId', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([])

    await getSugerenciasPrecioAction({})

    expect(prisma.producto.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', precioCosto: { gt: 0 } },
      select: { id: true, nombre: true, precioCosto: true, precioVenta: true, codigoInterno: true },
    })
  })
})

describe('aplicarSugerenciaPrecioAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser)
    vi.mocked(prisma.productoCostSheetTemplate.findMany).mockResolvedValue([])
  })

  it('rechaza usuarios no-manager antes de modificar precios o registrar auditoría', async () => {
    const nonManagerUser: AuthenticatedUser = { ...mockUser, tenantRole: 'economico' }
    vi.mocked(getCurrentUser).mockResolvedValue(nonManagerUser)

    const failure = expectActionFailure(
      await aplicarSugerenciaPrecioAction({ productoIds: ['p1'], propuestas: [{ productoId: 'p1', precioCosto: 100, precioVentaActual: 120, precioSugerido: 143, margenObjetivo: 0.30 }] }),
    )
    expect(failure.error.message).toContain('No tienes permisos')

    expect(prisma.producto.findMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.producto.update).not.toHaveBeenCalled()
    expect(recordCostChange).not.toHaveBeenCalled()
    expect(mockRequirePermission).toHaveBeenCalledWith(
      nonManagerUser,
      'inventario.ficha-costo.aplicar-precios',
      'aplicar precios sugeridos',
    )
  })

  it('prioriza el plan bulk sobre el rol y no consulta Prisma', async () => {
    const nonManagerBasicUser: AuthenticatedUser = {
      ...mockUser,
      tenantRole: 'economico',
      planFeatures: { 'ficha-costo': true, 'ficha-costo-bulk': false },
    }
    vi.mocked(getCurrentUser).mockResolvedValue(nonManagerBasicUser)

    const failure = expectActionFailure(
      await aplicarSugerenciaPrecioAction({ productoIds: ['p1'], propuestas: [{ productoId: 'p1', precioCosto: 100, precioVentaActual: 120, precioSugerido: 143, margenObjetivo: 0.30 }] }),
    )
    expect(failure.error).toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' })
    expect(mockRequirePermission).not.toHaveBeenCalled()
    expect(prisma.producto.findMany).not.toHaveBeenCalled()
  })

  it('aplica precio sugerido y registra auditoría', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'p1', nombre: 'A', precioCosto: 100, precioVenta: 120 },
    ] as any)
    vi.mocked(prisma.$transaction).mockImplementation(async (fn: any) => {
      if (typeof fn === 'function') return fn(prisma)
      return fn
    })
    vi.mocked(prisma.producto.update).mockResolvedValue({ id: 'p1', precioVenta: 143 } as any)

    const data = expectActionSuccess(await aplicarSugerenciaPrecioAction(
      { productoIds: ['p1'], propuestas: [{ productoId: 'p1', precioCosto: 100, precioVentaActual: 120, precioSugerido: 143, margenObjetivo: 0.30 }] },
    )).data

    expect(data.updated).toBe(1)
    expect(recordCostChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'MANUAL_EDIT' }),
    )
    expect(mockRequirePermission).toHaveBeenCalledWith(
      mockUser,
      'inventario.ficha-costo.aplicar-precios',
      'aplicar precios sugeridos',
    )
  })

  it('no expone detalles internos cuando falla la actualización', async () => {
    const dbError = new Error('Prisma P2025: tabla Producto detalle sensible')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(prisma.producto.findMany).mockResolvedValue([
      { id: 'p1', precioCosto: 100, precioVenta: 120 },
    ] as any)
    vi.mocked(prisma.$transaction).mockRejectedValue(dbError)

    const data = expectActionSuccess(await aplicarSugerenciaPrecioAction(
      { productoIds: ['p1'], propuestas: [{ productoId: 'p1', precioCosto: 100, precioVentaActual: 120, precioSugerido: 143, margenObjetivo: 0.30 }] },
    )).data

    expect(data.errors).toEqual([
      { productoId: 'p1', message: 'No se pudo aplicar el precio sugerido' },
    ])
    expect(consoleError).toHaveBeenCalledWith(
      'Error aplicando sugerencia de precio',
      expect.objectContaining({ productoId: 'p1', tenantId: 'tenant-1', error: dbError }),
    )
    consoleError.mockRestore()
  })
})

describe('R27 publicación de sugerencia', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser)
    vi.mocked(prisma.productoCostSheetTemplate.findMany).mockResolvedValue([])
  })
  it('#158 margen bruto objetivo 30% produce 143 para costo 100', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([{ id: 'p1', precioCosto: 100, precioVenta: 120 }] as any)
    const data = expectActionSuccess(await getSugerenciasPrecioAction({})).data
    expect(data[0].precioSugerido).toBe(143)
  })
  it('#162 no publica el precio recalculado si la propuesta aprobada cambió', async () => {
    vi.mocked(prisma.producto.findMany).mockResolvedValue([{ id: 'p1', precioCosto: 100, precioVenta: 120 }] as any)
    const [preview] = expectActionSuccess(await getSugerenciasPrecioAction({})).data
    vi.mocked(prisma.producto.findMany).mockResolvedValue([{ id: 'p1', precioCosto: 200, precioVenta: 120 }] as any)
    vi.mocked(prisma.$transaction).mockImplementation(async (fn: any) => fn(prisma))
    vi.mocked(prisma.producto.update).mockResolvedValue({ id: 'p1', precioVenta: 260 } as any)
    const data = expectActionSuccess(await aplicarSugerenciaPrecioAction({
      productoIds: ['p1'], propuestas: [preview],
    } as any)).data
    expect(data.updated).toBe(0)
    expect(data.errors).toHaveLength(1)
    expect(prisma.producto.update).not.toHaveBeenCalled()
    expect(recordCostChange).not.toHaveBeenCalled()
  })
})
