'use server'

import { revalidatePath } from 'next/cache'
import { withAction, ActionError } from '@/lib/server-actions'
import { prisma } from '@/lib/prisma'
import {
  requirePermission,
} from '@/lib/services/tenant-scope'
import { recordCostChange, CostChangeReason } from '@/lib/cost-history-utils'
import type { AuthenticatedUser } from '@/lib/auth-middleware'
import { requireFichaCostoFeature } from './lib/require-feature'
import { validateInput, productIdsSchema, MAX_PRODUCT_IDS } from './lib/input-validation'
import { calcularPrecioSugerido } from './lib/template-calc'
import { z } from 'zod'

// ─── Tipos ─────────────────────────────────────────────────

const MARGEN_DEFAULT = 0.30
const propuestaSchema = z.object({
  productoId: z.string().min(1),
  precioCosto: z.number().finite().positive(),
  precioVentaActual: z.number().int().nonnegative(),
  precioSugerido: z.number().int().positive(),
  margenObjetivo: z.number().gt(0).lt(1),
})
const precioEntero = (costo: number, margen: number) => Math.ceil(calcularPrecioSugerido(costo, margen))

export interface SugerenciaPrecioItem {
  productoId: string
  nombre: string
  codigoInterno: string | null
  precioCosto: number
  precioVentaActual: number
  precioSugerido: number
  diffAbsoluto: number
  diffPorcentaje: number
  margenObjetivo: number
  tienePlantilla: boolean
}

export interface AplicarSugerenciaInput {
  productoIds: string[]
  propuestas: Array<Pick<SugerenciaPrecioItem, 'productoId' | 'precioCosto' | 'precioVentaActual' | 'precioSugerido' | 'margenObjetivo'>>
}

export interface AplicarSugerenciaResult {
  updated: number
  skipped: number
  errors: Array<{ productoId: string; message: string }>
}

// ─── getSugerenciasPrecioAction ────────────────────────────

/**
 * @description Calcula sugerencias de precio para todos los productos del
 *   tenant. El precio sugerido = precioCosto / (1 − margenObjetivo). Si el
 *   producto tiene una plantilla activa, usa su margenObjetivo. Si no, usa
 *   el margen default del 30%.
 */
export const getSugerenciasPrecioAction = withAction(
  async (_input: {}, user: AuthenticatedUser): Promise<SugerenciaPrecioItem[]> => {
    const tenantId = requireFichaCostoFeature(user, 'ficha-costo')

    const productos = await prisma.producto.findMany({
      where: { tenantId, precioCosto: { gt: 0 } },
      select: {
        id: true,
        nombre: true,
        precioCosto: true,
        precioVenta: true,
        codigoInterno: true,
      },
    })

    // Cargar plantillas activas en batch
    const templates = await prisma.productoCostSheetTemplate.findMany({
      where: {
        tenantId,
        esActiva: true,
        productoId: { in: productos.map((p) => p.id) },
      },
      select: { productoId: true, margenObjetivo: true },
    })
    const templateMap = new Map(templates.map((t) => [t.productoId, t.margenObjetivo]))

    return productos.map((p) => {
      const margen = templateMap.get(p.id) ?? MARGEN_DEFAULT
      const precioSugerido = precioEntero(p.precioCosto, margen)
      const diff = precioSugerido - p.precioVenta

      return {
        productoId: p.id,
        nombre: p.nombre,
        codigoInterno: p.codigoInterno,
        precioCosto: p.precioCosto,
        precioVentaActual: p.precioVenta,
        precioSugerido,
        diffAbsoluto: diff,
        diffPorcentaje: p.precioVenta > 0
          ? Math.round((diff / p.precioVenta) * 10000) / 100
          : 100,
        margenObjetivo: margen,
        tienePlantilla: templateMap.has(p.id),
      }
    })
  },
)

// ─── aplicarSugerenciaPrecioAction ─────────────────────────

/**
 * @description Aplica el precio sugerido a los productos seleccionados.
 *   El precio sugerido = precioCosto / (1 − margenObjetivo). Registra
 *   cambios en ProductoCostHistory para auditoría.
 */
export const aplicarSugerenciaPrecioAction = withAction(
  async (
    input: AplicarSugerenciaInput,
    user: AuthenticatedUser,
  ): Promise<AplicarSugerenciaResult> => {
    const parsed = validateInput(productIdsSchema, input)
    const tenantId = requireFichaCostoFeature(user, 'ficha-costo')
    requireFichaCostoFeature(user, 'ficha-costo-bulk')
    requirePermission(user, 'inventario.ficha-costo.aplicar-precios', 'aplicar precios sugeridos')

    const propuestas = validateInput(z.array(propuestaSchema).min(1).max(MAX_PRODUCT_IDS), input.propuestas)
    const propuestasPorId = new Map(propuestas.map(p => [p.productoId, p]))
    if (propuestas.length !== parsed.productoIds.length || propuestasPorId.size !== propuestas.length
      || parsed.productoIds.some(id => !propuestasPorId.has(id))) {
      throw new ActionError('Confirme una propuesta por cada producto seleccionado', 'VALIDATION_ERROR')
    }

    let updated = 0
    const errors: AplicarSugerenciaResult['errors'] = []
    for (const productoId of parsed.productoIds) {
      const propuesta = propuestasPorId.get(productoId)!
      try {
        await prisma.$transaction(async (tx) => {
          const [p] = await tx.producto.findMany({
            where: { id: productoId, tenantId, precioCosto: { gt: 0 } },
            select: { id: true, precioCosto: true, precioVenta: true },
          })
          if (!p) throw new ActionError('Producto no disponible', 'NOT_FOUND')
          const [template] = await tx.productoCostSheetTemplate.findMany({
            where: { tenantId, esActiva: true, productoId },
            select: { margenObjetivo: true },
          })
          const margen = template?.margenObjetivo ?? MARGEN_DEFAULT
          const newPrecio = precioEntero(p.precioCosto, margen)
          if (p.precioCosto !== propuesta.precioCosto || p.precioVenta !== propuesta.precioVentaActual
            || margen !== propuesta.margenObjetivo || newPrecio !== propuesta.precioSugerido) {
            throw new ActionError('La propuesta cambió. Recargue y vuelva a aprobar el precio.', 'CONFLICT')
          }
          await tx.producto.update({
            where: { id: p.id, tenantId, precioCosto: p.precioCosto, precioVenta: p.precioVenta },
            data: { precioVenta: newPrecio },
          })
          await recordCostChange(tx, {
            productoId: p.id,
            oldPrecioCosto: p.precioCosto,
            newPrecioCosto: p.precioCosto,
            oldPrecioVenta: p.precioVenta,
            newPrecioVenta: newPrecio,
            reason: CostChangeReason.MANUAL_EDIT,
            changedBy: user.userId || 'system',
            notes: `Sugerencia de precio aplicada (margen ${(margen * 100).toFixed(0)}%)`,
          })
        }, { isolationLevel: 'Serializable' })
        updated++
      } catch (err) {
        console.error('Error aplicando sugerencia de precio', { productoId, tenantId, error: err })
        errors.push({
          productoId,
          message: err instanceof ActionError && err.code === 'CONFLICT'
            ? err.message : 'No se pudo aplicar el precio sugerido',
        })
      }
    }

    const skipped = parsed.productoIds.length - updated - errors.length

    revalidatePath('/busy/ficha-costo')
    return { updated, skipped, errors }
  },
)
