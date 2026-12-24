import { describe, expect, it, vi } from 'vitest'
import { getComisionEmpleado } from '../services/comision-service'
import { prisma } from '@/lib/prisma'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    venta: { findMany: vi.fn() },
    devolucionVenta: { findMany: vi.fn() },
  },
}))

describe('#183 comisión neta por cohorte de venta', () => {
  it('recalcula el mes de la venta aun si la devolución se registró posteriormente, sin descontarla de otra venta', async () => {
    const enero = new Date('2026-01-01'), finEnero = new Date('2026-01-31T23:59:59.999Z')
    const febrero = new Date('2026-02-01'), finFebrero = new Date('2026-02-28T23:59:59.999Z')
    const ventas = [
      { ventaId: 'jan', empleadoId: 'e', total: 100, estado: 'FACTURADA', deletedAt: null, createdAt: enero },
      { ventaId: 'feb', empleadoId: 'e', total: 200, estado: 'ENTREGADA', deletedAt: null, createdAt: febrero },
    ]
    const devoluciones = [
      { ventaId: 'jan', total: 100, createdAt: febrero },
    ]
    vi.mocked(prisma.venta.findMany).mockImplementation(async (args) => {
      const filtro = args?.where?.createdAt as { gte: Date; lte: Date }
      return ventas.filter(v => v.createdAt >= filtro.gte && v.createdAt <= filtro.lte) as never
    })
    vi.mocked(prisma.devolucionVenta.findMany).mockImplementation(async (args) => {
      const where = args?.where
      const ids = (where?.ventaId as { in?: string[] } | undefined)?.in
      const fechas = where?.createdAt as { gte: Date; lte: Date } | undefined
      return devoluciones.filter(d => (!ids || ids.includes(d.ventaId)) &&
        (!fechas || d.createdAt >= fechas.gte && d.createdAt <= fechas.lte)) as never
    })
    const base = { tenantId: 't', empleadoId: 'e', comisionPct: 10 }
    const previa = await getComisionEmpleado({ ...base, desde: enero, hasta: finEnero })
    const nueva = await getComisionEmpleado({ ...base, desde: febrero, hasta: finFebrero })
    expect(previa).toMatchObject({ baseBruta: 100, baseNeta: 0, comisionCalculada: 0 })
    expect(nueva).toMatchObject({ baseBruta: 200, baseNeta: 200, comisionCalculada: 20 })
  })
})
