import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getConceptos, getValesSalida, getValeSalida, createValeSalida, updateValeSalida, anularValeSalida } from './vales'
import { ServerActionError } from '../errors'
import { getCurrentUser } from '@/lib/server-actions/get-current-user'
import { crearValeWorkflow, anularValeWorkflow } from '@/features/produccion/services/vale-salida-workflow'
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }))
vi.mock('@/features/produccion/services/vale-salida-workflow', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/produccion/services/vale-salida-workflow')>()),
  crearValeWorkflow: vi.fn(), anularValeWorkflow: vi.fn(),
}))


vi.mock('@/lib/api/client', () => ({
  getAuthenticatedContext: vi.fn(),
}))
vi.mock('@/lib/prisma', () => {
  const db = {
    gastosDE: { findMany: vi.fn() },
    valeSalida: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    $transaction: vi.fn(async fn => fn(db)),
  }
  return { default: db, prisma: db }
})

import { getAuthenticatedContext } from '@/lib/api/client'
import prisma from '@/lib/prisma'

describe('produccion/vales fetcher', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u1', name: 'Fixture', email: 'fixture@test.invalid', isActive: true, tenantId: 't1', tenantRole: 'manager', role: 'regularUser', permissions: new Set(['produccion.vales.gestionar']) })
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId: 'u1', tenantId: 't1' })
  })

  it('getConceptos should return distinct concept list', async () => {
    vi.mocked(prisma.gastosDE.findMany).mockResolvedValue([{ concepto: 'Merma' }, { concepto: 'Consumo' }] as any)
    const result = await getConceptos()
    expect(result).toEqual(['Merma', 'Consumo'])
    expect(prisma.gastosDE.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 't1' },
      }),
    )
  })

  it('getValesSalida should return list with items', async () => {
    vi.mocked(prisma.valeSalida.findMany).mockResolvedValue([{ valeSalidaId: 'v1', concepto: 'Test', ValeSalidaItem: [] }] as any)
    const result = await getValesSalida()
    expect(result).toHaveLength(1)
  })

  it('getValeSalida should return single vale', async () => {
    vi.mocked(prisma.valeSalida.findFirst).mockResolvedValue({ valeSalidaId: 'v1', ValeSalidaItem: [] } as any)
    const result = await getValeSalida('v1')
    expect(result.valeSalidaId).toBe('v1')
  })

  it('getValeSalida should throw 404 when not found', async () => {
    vi.mocked(prisma.valeSalida.findFirst).mockResolvedValue(null)
    try {
      await getValeSalida('invalid')
      expect.unreachable()
    } catch (e) {
      expect((e as ServerActionError).status).toBe(404)
    }
  })

  it('createValeSalida delegates to the canonical stock workflow with the authenticated tenant', async () => {
    vi.mocked(crearValeWorkflow).mockResolvedValue({ valeSalidaId: 'new' } as Awaited<ReturnType<typeof crearValeWorkflow>>)
    const payload = { concepto: 'Test', items: [{ productoId: 'p1', cantidad: 5 }] }
    await expect(createValeSalida(payload)).resolves.toMatchObject({ valeSalidaId: 'new' })
    expect(crearValeWorkflow).toHaveBeenCalledWith('t1', 'u1', payload)
  })

  it('rejects mutations without management permission before calling the workflow', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u1', name: 'Fixture', email: 'fixture@test.invalid', isActive: true, tenantId: 't1', tenantRole: 'dependiente', role: 'regularUser', permissions: new Set() })
    await expect(createValeSalida({ concepto: 'Test', items: [{ productoId: 'p1', cantidad: 5 }] })).rejects.toMatchObject({ status: 403 })
    await expect(anularValeSalida('v1')).rejects.toMatchObject({ status: 403 })
    expect(crearValeWorkflow).not.toHaveBeenCalled()
    expect(anularValeWorkflow).not.toHaveBeenCalled()
  })

  it('rejects a missing active tenant before mutating stock', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u1', name: 'Fixture', email: 'fixture@test.invalid', isActive: true, role: 'regularUser' })
    await expect(anularValeSalida('v1')).rejects.toMatchObject({ status: 403 })
    expect(anularValeWorkflow).not.toHaveBeenCalled()
  })

  it('updateValeSalida should patch vale', async () => {
    vi.mocked(prisma.valeSalida.findFirst).mockResolvedValue({ valeSalidaId: 'v1', estado: 'PENDIENTE', concepto: 'Updated', ValeSalidaItem: [] } as any)
    vi.mocked(prisma.valeSalida.updateMany).mockResolvedValue({ count: 1 })
    const result = await updateValeSalida('v1', { concepto: 'Updated' })
    expect(result.valeSalidaId).toBe('v1')
  })

  it('rejects a missing active tenant before queries', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u1', name: 'Fixture', email: 'fixture@test.invalid', isActive: true, role: 'regularUser' })
    await expect(getValesSalida()).rejects.toMatchObject({ status: 403 })
    await expect(getValeSalida('v1')).rejects.toMatchObject({ status: 403 })
    await expect(updateValeSalida('v1', { concepto: 'Cambio' })).rejects.toMatchObject({ status: 403 })
    expect(prisma.valeSalida.findMany).not.toHaveBeenCalled()
    expect(prisma.valeSalida.findFirst).not.toHaveBeenCalled()
  })

  it('rejects an edit when cancellation wins the state comparison', async () => {
    vi.mocked(prisma.valeSalida.findFirst).mockResolvedValue({ valeSalidaId: 'v1', estado: 'PENDIENTE', ValeSalidaItem: [] } as any)
    vi.mocked(prisma.valeSalida.updateMany).mockResolvedValue({ count: 0 })
    await expect(updateValeSalida('v1', { concepto: 'Cambio' })).rejects.toMatchObject({ status: 400 })
    expect(prisma.valeSalida.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { valeSalidaId: 'v1', tenantId: 't1', estado: 'PENDIENTE' },
    }))
    expect(prisma.valeSalida.findFirst).toHaveBeenCalledTimes(1)
  })

  it('anularValeSalida delegates to compensating workflow without deleting the document', async () => {
    vi.mocked(anularValeWorkflow).mockResolvedValue({ success: true, message: 'Vale anulado correctamente.' })
    expect((await anularValeSalida('v1')).success).toBe(true)
    expect(anularValeWorkflow).toHaveBeenCalledWith('t1', 'u1', 'v1')
    expect(prisma.valeSalida.delete).not.toHaveBeenCalled()
  })
})
