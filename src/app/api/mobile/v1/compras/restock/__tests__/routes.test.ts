import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), findMany: vi.fn(), count: vi.fn(), motor: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: mocks.auth }));
vi.mock('@/lib/prisma', () => ({ prisma: { compraProducto: { findMany: mocks.findMany, count: mocks.count } } }));
vi.mock('@/features/productos/services/restock-reversal', () => ({ anularRestockAutorizado: mocks.motor }));
import { GET } from '../route';
import { POST } from '../[id]/cancel/route';

const list = (query = '') => new Request('http://localhost/api/mobile/v1/compras/restock' + query);
const cancel = (body: object) => new Request('http://localhost/api/mobile/v1/compras/restock/c1/cancel', { method: 'POST', body: JSON.stringify(body) });
const ctx = { params: Promise.resolve({ id: 'c1' }) };

describe('RESTOCK móvil v1', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ user: { tenantId: 't1', userId: 'u1', role: 'admin' } });
    mocks.count.mockResolvedValue(1);
    mocks.findMany.mockResolvedValue([{ compraProductoId: 'c1', productoId: 'p1', cantidad: 3,
      precioUnitario: new Prisma.Decimal(100.5), total: new Prisma.Decimal(301.5),
      estado: 'PENDIENTE', formaPago: 'PAGO_PARCIAL', fechaCompra: new Date('2026-12-22') }]);
  });
  it('lista solo reposiciones del tenant y serializa los importes como números', async () => {
    const res = await GET(list('?productoId=p1&tenantId=ajeno'));
    expect(res.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't1', productoId: 'p1', deletedAt: null, tipoOperacion: 'RESTOCK' },
    }));
    expect(await res.json()).toMatchObject({ items: [{ compraId: 'c1', precioUnitario: 100.5, total: 301.5, puedeAnular: true }] });
  });
  it('exige permiso de gestión antes de leer costos', async () => {
    mocks.auth.mockResolvedValue({ user: { tenantId: 't1', userId: 'u1', role: 'regularUser', permissions: new Set() } });
    expect((await GET(list())).status).toBe(403);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
  it('rechaza contexto sin tenant sin consultar ni anular', async () => {
    mocks.auth.mockResolvedValue({ user: { userId: 'u1', role: 'admin' } });
    expect((await GET(list())).status).toBe(403);
    expect((await POST(cancel({ motivo: 'error' }), ctx)).status).toBe(403);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.motor).not.toHaveBeenCalled();
  });
  it('rechaza paginación inválida antes de leer', async () => {
    expect((await GET(list('?limit=0'))).status).toBe(400);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
  it('anula con identidad de ruta y no acepta tenant del cuerpo', async () => {
    mocks.motor.mockResolvedValue({ id: 'c1', estado: 'ANULADA' });
    const res = await POST(cancel({ tenantId: 'ajeno', id: 'otro', motivo: 'error' }), ctx);
    expect(await res.json()).toEqual({ id: 'c1', estado: 'ANULADA' });
    expect(mocks.motor).toHaveBeenCalledWith({ id: 'c1', motivo: 'error' }, { tenantId: 't1', userId: 'u1', role: 'admin' });
  });
});
