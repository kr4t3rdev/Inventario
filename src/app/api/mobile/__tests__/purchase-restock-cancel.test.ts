import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), motor: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.auth }));
vi.mock('@/features/productos/services/restock-reversal', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/productos/services/restock-reversal')>();
  return { ...actual, anularRestockAutorizado: mocks.motor };
});
import { POST } from '../purchases/[id]/cancel/route';
import { ActionError } from '@/lib/server-actions/types';
const ctx = { params: Promise.resolve({ id: 'compra-1' }) };
const request = (body: string) => new Request('http://localhost/api/mobile/purchases/compra-1/cancel', { method: 'POST', body });
describe('anulación RESTOCK móvil', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({ user: { tenantId: 'tenant-1', userId: 'u1' } }); });
  it('propaga tenant autenticado e ID de ruta, no los del body', async () => {
    mocks.motor.mockResolvedValue({ id: 'compra-1', estado: 'ANULADA' });
    expect((await POST(request(JSON.stringify({ id: 'ajeno', tenantId: 'ajeno', motivo: 'Error de compra' })), ctx)).status).toBe(200);
    expect(mocks.motor).toHaveBeenCalledWith({ id: 'compra-1', motivo: 'Error de compra' }, { tenantId: 'tenant-1', userId: 'u1' });
  });
  it.each([['FORBIDDEN',403],['TENANT_REQUIRED',403],['NOT_FOUND',404],['VALIDATION_ERROR',400],['RESTOCK_NOT_REVERSIBLE',409]])('devuelve %s como %d', async (code, status) => {
    mocks.motor.mockRejectedValue(new ActionError('Error controlado', code));
    expect((await POST(request('{}'), ctx)).status).toBe(status);
  });
  it('devuelve 401 sin invocar motor', async () => {
    mocks.auth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await POST(request('{}'), ctx)).status).toBe(401);
    expect(mocks.motor).not.toHaveBeenCalled();
  });
});
