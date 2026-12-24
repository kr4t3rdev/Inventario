import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  contrato: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  contratoVersion: { create: vi.fn() },
  cliente: { findFirst: vi.fn(), update: vi.fn() },
  vendor: { findFirst: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: vi.fn() }))
vi.mock('@/features/contratos/lib/numeroContratoGenerator', () => ({
  crearContratoConConsecutivo: vi.fn(async ({ buildData, create }) => create(buildData(1, 'CV-0001'))),
}))
import { getCurrentUser } from '@/lib/server-actions/get-current-user'
import { authenticateUser } from '@/lib/auth-middleware'
import { bulkUpdateContratoStatusAction, createContratoAction, updateContratoAction } from '../actions'
import { bulkUpdateContratoStatusHandler, createContratoHandler, updateContratoHandler } from '../api/handlers'

const user = { userId: 'person', tenantId: 'company', role: 'admin', tenantRole: 'manager', name: 'Test', email: 'test@example.com', isActive: true } as const
const contract = { contratoId: 'contract', tenantId: 'company', estado: 'BORRADOR', tipo: 'OTRO', clienteId: 'client', vendorId: null, numeroContrato: 'OT-0001', fechaFin: new Date('2026-12-31') }
const input = { tipo: 'OTRO', clienteId: 'client', fechaInicio: '2026-12-01T12:00:00.000Z' }
const request = (body: unknown, method = 'POST') => new Request('http://localhost/api/contratos', { method, body: JSON.stringify(body) }) as never
const context = { params: Promise.resolve({ id: 'contract' }) }

describe('R28 business lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCurrentUser).mockResolvedValue(user)
    vi.mocked(authenticateUser).mockResolvedValue({ user } as never)
    db.contrato.findFirst.mockResolvedValue(contract)
    db.contrato.create.mockResolvedValue(contract)
    db.contrato.update.mockResolvedValue(contract)
    db.cliente.findFirst.mockResolvedValue({ clienteId: 'client' })
    db.vendor.findFirst.mockResolvedValue({ vendorId: 'vendor' })
    db.cliente.update.mockResolvedValue({})
    db.contratoVersion.create.mockResolvedValue({})
    db.$transaction.mockImplementation(async fn => fn(db))
  })
  it.each(['action', 'api'])('#187 bulk approval through %s records server evidence', async channel => {
    db.contrato.findMany.mockResolvedValueOnce([{ contratoId: 'contract', estado: 'PENDIENTE_APROBACION' }]).mockResolvedValueOnce([{ contratoId: 'contract', estado: 'APROBADO' }])
    db.contrato.updateMany.mockResolvedValue({ count: 1 })
    const body = { ids: ['contract'], estado: 'APROBADO' as const }
    if (channel === 'action') expect((await bulkUpdateContratoStatusAction(body)).success).toBe(true)
    else expect((await bulkUpdateContratoStatusHandler(request(body))).status).toBe(200)
    expect(db.contrato.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ estado: 'APROBADO', aprobadoPor: 'person', fechaAprobacion: expect.any(Date) }) }))
  })
  it.each(['action', 'api'])('#188 ordinary content edit through %s cannot change finalized contract', async channel => {
    db.contrato.findFirst.mockResolvedValue({ ...contract, estado: 'FINALIZADO' })
    if (channel === 'action') expect((await updateContratoAction({ contratoId: 'contract', observaciones: 'nuevo' })).success).toBe(false)
    else expect((await updateContratoHandler(request({ observaciones: 'nuevo' }, 'PUT'), context)).status).toBe(409)
    expect(db.contrato.update).not.toHaveBeenCalled()
  })
  it.each(['action', 'api'])('#190 rejects resulting dual counterpart through %s', async channel => {
    if (channel === 'action') expect((await updateContratoAction({ contratoId: 'contract', vendorId: 'vendor' })).success).toBe(false)
    else expect((await updateContratoHandler(request({ vendorId: 'vendor' }, 'PUT'), context)).status).toBe(400)
    expect(db.contrato.update).not.toHaveBeenCalled()
  })
  it.each(['action', 'api'])('#191 rolls back header after initial version fails through %s', async channel => {
    let headerPersisted = false
    db.contrato.create.mockImplementation(async () => { headerPersisted = true; return contract })
    db.contratoVersion.create.mockRejectedValueOnce(new Error('test storage failure'))
    db.$transaction.mockImplementation(async fn => {
      const before = headerPersisted
      try { return await fn(db) } catch (e) { headerPersisted = before; throw e }
    })
    if (channel === 'action') expect((await createContratoAction(input)).success).toBe(false)
    else expect((await createContratoHandler(request(input))).status).toBe(500)
    expect(headerPersisted).toBe(false)
    expect(db.$transaction).toHaveBeenCalledTimes(1)
  })
})
