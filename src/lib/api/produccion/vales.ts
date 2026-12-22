import prisma from '@/lib/prisma'
import { getAuthenticatedContext } from '@/lib/api/client'
import { ServerActionError } from '@/lib/api/errors'
import type { ValeSalida, CreateValeSalidaPayload } from '@/app/models/model'
import { getCurrentUser } from '@/lib/server-actions/get-current-user'
import { requirePermission } from '@/lib/services/tenant-scope'
import { createValeSchema, crearValeWorkflow, anularValeWorkflow } from '@/features/produccion/services/vale-salida-workflow'
import { ActionError } from '@/lib/server-actions/types'
import { z } from 'zod'
import { consultarVales, consultarVale, editarVale } from '@/features/produccion/services/vale-salida-query'

async function requireValeActor() {
  const user = await getCurrentUser()
  if (!user) throw new ServerActionError('Vales', 'UNKNOWN', 401, 'No autenticado')
  const tenantId = requireTenant(user)
  requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida')
  return { tenantId, userId: user.userId }
}
function mutationError(error: unknown, action: string, method: string): never {
  if (error instanceof ServerActionError) throw error
  const status = error instanceof ActionError
    ? error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404 : 400
    : error instanceof z.ZodError || (error instanceof Error && 'statusCode' in error && error.statusCode === 400) ? 400 : 500
  throw new ServerActionError(action, method, status, error instanceof Error ? error.message : 'Error de vale')
}


function requireTenant(ctx: { tenantId?: string }): string {
  if (!ctx.tenantId) throw new ServerActionError('Produccion', 'UNKNOWN', 403, 'Se requiere un tenant activo')
  return ctx.tenantId
}

export async function getConceptos(): Promise<string[]> {
  const ctx = await getAuthenticatedContext()
  const tenantId = requireTenant(ctx)

  try {
    const conceptos = await prisma.gastosDE.findMany({
      where: { tenantId },
      select: { concepto: true },
  // @ts-expect-error TODO: fix prisma distinct type
      distinct: ['concepto'],
  // @ts-expect-error TODO: fix prisma orderBy type
      orderBy: {
      concepto: 'asc'
      },
    })
  // @ts-expect-error TODO: fix return type
    return conceptos.map((c: {
    concepto: string
    }) => c.concepto)
  } catch (error) {
    throw new ServerActionError('getConceptos', 'GET', 500, error instanceof Error ? error.message : 'Error al obtener conceptos')
  }
}

export async function getValesSalida(params?: {
  concepto?: string
  estado?: string
}): Promise<ValeSalida[]> {
  try {
    const { tenantId } = await requireValeActor()
    return await consultarVales(tenantId, params) as any
  } catch (error) {
    mutationError(error, 'getValesSalida', 'GET')
  }
}

export async function getValeSalida(valeSalidaId: string): Promise<ValeSalida> {
  try {
    const { tenantId } = await requireValeActor()
    return await consultarVale(tenantId, valeSalidaId) as any
  } catch (error) {
    mutationError(error, 'getValeSalida', 'GET')
  }
}

export async function createValeSalida(payload: CreateValeSalidaPayload & { userId?: string }): Promise<ValeSalida> {
  try {
    const actor = await requireValeActor()
    return await crearValeWorkflow(actor.tenantId, actor.userId, createValeSchema.parse(payload)) as any
  } catch (error) {
    if (error instanceof ServerActionError) throw error
    mutationError(error, 'createValeSalida', 'POST')
  }
}

export async function updateValeSalida(
  valeSalidaId: string,
  data: { concepto?: string; observaciones?: string }
): Promise<ValeSalida> {
  try {
    const { tenantId } = await requireValeActor()
    return await editarVale(tenantId, valeSalidaId, data) as any
  } catch (error) {
    mutationError(error, 'updateValeSalida', 'PATCH')
  }
}

export async function anularValeSalida(valeSalidaId: string): Promise<{ success: boolean; message: string }> {
  try {
    const actor = await requireValeActor()
    return await anularValeWorkflow(actor.tenantId, actor.userId, valeSalidaId)
  } catch (error) {
    if (error instanceof ServerActionError) throw error
    mutationError(error, 'anularValeSalida', 'DELETE')
  }
}
