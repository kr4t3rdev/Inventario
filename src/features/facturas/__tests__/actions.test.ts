import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { factura: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn() } } }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { getFacturasAction, getFacturaByIdAction, updateFacturaAction, deleteFacturaAction } from '@/features/facturas/actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
const u: AuthenticatedUser = { userId: 'u1', name: 'T', email: 't@t.com', role: 'admin', isActive: true, tenantId: 't1', tenantRole: 'manager' };
describe('Facturas Actions', () => {
  beforeEach(() => vi.clearAllMocks());
  it('lista paginada con moneda original de la CxC para reportes', async () => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findMany).mockResolvedValue([]); vi.mocked(prisma.factura.count).mockResolvedValue(0); const r=await getFacturasAction(); expect(r.success).toBe(true); expect(expectActionSuccess(r).data!.data).toEqual([]); expect(prisma.factura.findMany).toHaveBeenCalledWith(expect.objectContaining({ include: expect.objectContaining({ cuentaPorCobrar: { select: { monedaOriginal: true } } }) })); });
  it('byId', async () => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findFirst).mockResolvedValue({facturaId:'f1'}as any); const r=await getFacturaByIdAction('f1'); expect(r.success).toBe(true); });
  it('byId not found', async () => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findFirst).mockResolvedValue(null); const r=await getFacturaByIdAction('fx'); expect(r.success).toBe(false); expect(expectActionFailure(r).error!.code).toBe('NOT_FOUND'); });
  it('actualiza descripción o mantiene estado sin inventar efecto económico', async () => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findFirst).mockResolvedValue({facturaId:'f1',estado:'PENDIENTE'} as any); vi.mocked(prisma.factura.update).mockResolvedValue({}as any); const r=await updateFacturaAction({facturaId:'f1',estado:'PENDIENTE',observaciones:'Nota'}); expect(r.success).toBe(true); });
  it.each([['PENDIENTE','PAGADA'],['PENDIENTE','ANULADA'],['PAGADA','PENDIENTE'],['ANULADA','VENCIDA']] as const)('requiere flujo económico de %s a %s', async (estadoActual, estado) => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findFirst).mockResolvedValue({idFactura:'f1',estado:estadoActual} as any); expect(await updateFacturaAction({facturaId:'f1',estado})).toMatchObject({ success: false, error: { code: 'FACTURA_ESTADO_ECONOMICO' } }); expect(prisma.factura.update).not.toHaveBeenCalled(); });
  it('elimina', async () => { vi.mocked(getCurrentUser).mockResolvedValue(u); vi.mocked(prisma.factura.findFirst).mockResolvedValue({facturaId:'f1'} as any); vi.mocked(prisma.factura.delete).mockResolvedValue({}as any); const r=await deleteFacturaAction('f1'); expect(r.success).toBe(true); });
  it('retorna FEATURE_NOT_AVAILABLE cuando el plan no incluye facturacion', async () => {
    const restrictedUser: AuthenticatedUser = { ...u, role: 'regularUser', tenantRole: 'manager', planFeatures: { facturacion: false } };
    vi.mocked(getCurrentUser).mockResolvedValue(restrictedUser);
    const r = await getFacturasAction();
    expect(r.success).toBe(false);
    expect(expectActionFailure(r).error!.code).toBe('FEATURE_NOT_AVAILABLE');
  });
});
