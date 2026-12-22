import { prisma } from '@/lib/prisma'
import { ActionError } from '@/lib/server-actions/types'
import { z } from 'zod'

const updateValeSchema = z.object({
  concepto: z.string().min(1).max(200).optional(),
  observaciones: z.string().max(1000).optional().nullable(),
})
const valeInclude = {
  ValeSalidaItem: {
    include: { Producto: { select: { id: true, nombre: true, precioCosto: true, stock: true, tenantId: true } } },
  },
}
const valePatchInclude = {
  ValeSalidaItem: {
    include: { Producto: { select: { id: true, nombre: true, tenantId: true } } },
  },
}
function safeValeResponse<T extends { ValeSalidaItem: Array<{ tenantId: string; Producto: { tenantId: string } | null }> }>(vale: T, tenantId: string) {
  if (vale.ValeSalidaItem.some(item => item.tenantId !== tenantId || item.Producto?.tenantId !== tenantId)) return null
  return {
    ...vale,
    ValeSalidaItem: vale.ValeSalidaItem.map(({ Producto, ...item }) => ({
      ...item,
      Producto: Producto ? (({ tenantId: _tenantId, ...product }) => product)(Producto) : null,
    })),
  }
}
const notFound = () => new ActionError('Vale de salida no encontrado.', 'NOT_FOUND')
const notPending = () => new ActionError('Solo se pueden modificar vales pendientes.', 'VALIDATION_ERROR')

export async function consultarVales(tenantId: string, params?: { concepto?: string; estado?: string }) {
  const concepto = params?.concepto?.trim()
  const estado = params?.estado?.trim()
  const vales = await prisma.valeSalida.findMany({
    where: { tenantId, ...(concepto ? { concepto: { contains: concepto, mode: 'insensitive' as const } } : {}),
      ...(estado ? { estado } : {}) },
    include: valeInclude,
    orderBy: { createdAt: 'desc' },
  })
  return vales.flatMap(vale => { const safe = safeValeResponse(vale, tenantId); return safe ? [safe] : [] })
}

export async function consultarVale(tenantId: string, id: string) {
  const vale = await prisma.valeSalida.findFirst({ where: { valeSalidaId: id, tenantId }, include: valeInclude })
  const safe = vale && safeValeResponse(vale, tenantId)
  if (!safe) throw notFound()
  return safe
}

export async function editarVale(tenantId: string, id: string, input: unknown) {
  const payload = updateValeSchema.parse(input)
  return prisma.$transaction(async tx => {
    const where = { valeSalidaId: id, tenantId }
    const current = await tx.valeSalida.findFirst({ where, include: valePatchInclude })
    if (!current || !safeValeResponse(current, tenantId)) throw notFound()
    if (current.estado.toLowerCase() !== 'pendiente') throw notPending()
    const updated = await tx.valeSalida.updateMany({ where: { ...where, estado: current.estado }, data: { ...payload, updatedAt: new Date() } })
    if (updated.count !== 1) throw notPending()
    const vale = await tx.valeSalida.findFirst({ where, include: valePatchInclude })
    const safe = vale && safeValeResponse(vale, tenantId)
    if (!safe) throw notFound()
    return safe
  })
}
