import { beforeEach, describe, expect, it, vi } from 'vitest'

const prisma = vi.hoisted(() => ({
  venta: { findMany: vi.fn() },
  ventaServicios: { findMany: vi.fn() },
  gastosDE: { findMany: vi.fn() },
  gastoCompra: { findMany: vi.fn() },
  pagosalario: { findMany: vi.fn() },
  turnoPuntoVenta: { findMany: vi.fn() },
  arqueoCaja: { findMany: vi.fn() },
  devolucionVenta: { aggregate: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ prisma }))
vi.mock('@/lib/server-actions', () => ({ withAction: (fn: unknown) => fn }))
vi.mock('@/lib/services/tenant-scope', () => ({ requireFeature: vi.fn(), requireTenant: () => 'tenant-r27' }))
vi.mock('@/lib/services/reembolsos-turno', () => ({ getReembolsosTurnoCup: vi.fn().mockResolvedValue(0) }))
import { getCuadreDiarioAction } from '../actions'
import { getReembolsosTurnoCup } from '@/lib/services/reembolsos-turno'

const query = () => (getCuadreDiarioAction as unknown as (date: string, user: unknown) => Promise<any>)('2026-06-22', {})
const date = new Date('2026-06-22T12:00:00')
const sale = { ventaId: 'sale', total: 10000, cantidad: 1, createdAt: date, turnoId: 't1', metodoPago: 'EFECTIVO', montoEfectivo: 10000 }
const effective = { tenantId: 'tenant-r27', estado: { in: ['ENTREGADA', 'FACTURADA'] }, ventaPadreId: null, deletedAt: null }
const turn = { id: 't1', estado: 'ABIERTO', fondoInicialCup: 0, arqueos: [] }

describe('R27 Cuadre diario', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getReembolsosTurnoCup).mockResolvedValue(0)
    for (const model of Object.values(prisma)) {
      if ('findMany' in model) model.findMany.mockResolvedValue([])
    }
    prisma.devolucionVenta.aggregate.mockResolvedValue({ _sum: { total: 0 } })
  })
  it('#164 queries only effective root sales today and yesterday', async () => {
    await query()
    expect(prisma.venta.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining(effective) }))
    expect(prisma.venta.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: expect.objectContaining(effective) }))
  })
  it('#165 nets partial returns in income, differences and comparison', async () => {
    prisma.venta.findMany.mockResolvedValueOnce([sale]).mockResolvedValueOnce([{ ...sale, total: 6000 }])
    prisma.ventaServicios.findMany.mockResolvedValueOnce([{ total: 3000, moneda: 'CUP', createdAt: date }]).mockResolvedValueOnce([])
    prisma.devolucionVenta.aggregate.mockResolvedValueOnce({ _sum: { total: 2000 } }).mockResolvedValueOnce({ _sum: { total: 1000 } })
    const data = await query()
    expect(data.resumen).toMatchObject({ totalVentas: 100, ventasNetas: 80, totalIngresos: 110, diferencia: 110, ingresosAyer: 50 })
  })
  it('#169 returns amounts in consistent display units including lists and method totals', async () => {
    prisma.venta.findMany.mockResolvedValueOnce([sale]).mockResolvedValueOnce([])
    prisma.turnoPuntoVenta.findMany.mockResolvedValue([turn])
    const data = await query()
    expect(data.resumen.totalVentas).toBe(data.totales.efectivoFinal)
    expect(data.ventas[0].total).toBe(100)
    expect(data.resumenMetodosPago[0].total).toBe(100)
  })
  it('#170 sums both counted and open shifts', async () => {
    prisma.venta.findMany.mockResolvedValueOnce([{ ...sale, turnoId: 't2', montoEfectivo: 3000, total: 3000 }]).mockResolvedValueOnce([])
    prisma.turnoPuntoVenta.findMany.mockResolvedValue([{ ...turn, id: 't1', arqueos: [{ totalEfectivoCup: 10000 }] }, { ...turn, id: 't2', fondoInicialCup: 5000 }])
    prisma.arqueoCaja.findMany.mockResolvedValue([{ turnoId: 't1', totalEfectivoCup: 10000 }])
    expect((await query()).totales.efectivoFinal).toBe(180)
  })
  it('#168 retains foreign services outside CUP totals', async () => {
    prisma.ventaServicios.findMany.mockResolvedValueOnce([{ ventaServicioId: 'cup', total: 10000, moneda: 'CUP', createdAt: date }, { ventaServicioId: 'usd', total: 10000, moneda: 'USD', createdAt: date }]).mockResolvedValueOnce([])
    const data = await query()
    expect(data.resumen.totalIngresos).toBe(100)
    expect(data.resumen.serviciosPorMoneda).toMatchObject({ CUP: 100, USD: 100 })
    expect(data.ventas.find((v: any) => v.id === 'usd')).toMatchObject({ moneda: 'USD', total: 100 })
  })
})
