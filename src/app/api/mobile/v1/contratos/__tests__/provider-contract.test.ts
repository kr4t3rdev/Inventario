import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'
const model = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ default: { contrato: model } }))
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: vi.fn().mockResolvedValue({ user: { tenantId: 'company' } }) }))
import { GET as list } from '../route'
import { GET as detail } from '../[id]/route'
const contract = { contratoId: 'provider-contract', clienteId: null, vendorId: 'vendor', numeroContrato: 'P-1', monto: 50, estado: 'ACTIVO', fechaInicio: new Date(), createdAt: new Date(), updatedAt: new Date() }
describe('mobile vendor contract', () => {
  it('#194 returns a valid vendor contract under the authoritative schema', async () => {
    model.findMany.mockResolvedValue([contract]); model.findFirst.mockResolvedValue(contract)
    const { components } = JSON.parse(readFileSync('docs/openapi/mobile-v1.json', 'utf8'))
    const allowed = components.schemas.Contrato.properties.clienteId.type
    const req = new Request('http://localhost/api/mobile/v1/contratos')
    const a = await (await list(req)).json()
    const b = await (await detail(req, { params: Promise.resolve({ id: contract.contratoId }) })).json()
    expect(a.items[0].clienteId).toBeNull(); expect(b.contrato.clienteId).toBeNull()
    expect(allowed).toContain('null')
  })
})
