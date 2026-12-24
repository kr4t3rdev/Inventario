import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/prisma', () => ({ prisma: { venta: { findMany: vi.fn() }, gastoCompra: { findMany: vi.fn() }, empleado: { findMany: vi.fn() }, merma: { findMany: vi.fn() }, compraDocumentoItem: { findMany: vi.fn() }, purchaseAllocation: { groupBy: vi.fn() }, producto: { findMany: vi.fn() }, stockUbicacion: { findMany: vi.fn() } } }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { getReporteFinancieroAction, getValorInventarioFifoAction } from '@/features/reportes-financieros/actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
const u: AuthenticatedUser = { userId: 'u1', name: 'T', email: 't@t.com', role: 'admin', isActive: true, tenantId: 't1', tenantRole: 'manager' };
describe('Reportes Actions', () => {
  beforeEach(() => vi.clearAllMocks());
  it('R30 #225 current valuation never adds CUP and USD source prices', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.compraDocumentoItem.findMany).mockResolvedValue([
      { compraDocumentoItemId: 'a', productoId: 'p1', cantidad: 1, precioUnitario: 100, compraDocumento: { moneda: 'CUP' } },
      { compraDocumentoItemId: 'b', productoId: 'p1', cantidad: 1, precioUnitario: 100, compraDocumento: { moneda: 'USD' } },
    ] as never);
    vi.mocked(prisma.purchaseAllocation.groupBy).mockResolvedValue([]);
    vi.mocked(prisma.producto.findMany).mockResolvedValue([{ id: 'p1', precioCosto: 100 }] as never);
    vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([{ productoId: 'p1', cantidad: 2 }] as never);
    expect(await getValorInventarioFifoAction()).toMatchObject({
      success: false, error: { code: 'VALORIZACION_MONEDA_NO_VERIFICABLE' },
    });
  });

  it('R30 #225 does not suppress CUP stock because a foreign source is fully consumed', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.compraDocumentoItem.findMany).mockResolvedValue([
      { compraDocumentoItemId: 'a', productoId: 'p1', cantidad: 1, precioUnitario: 200, compraDocumento: { moneda: 'CUP' } },
      { compraDocumentoItemId: 'b', productoId: 'p1', cantidad: 1, precioUnitario: 100, compraDocumento: { moneda: 'USD' } },
    ] as never);
    vi.mocked(prisma.purchaseAllocation.groupBy).mockResolvedValue([
      { compraDocumentoItemId: 'b', _sum: { cantidad: 1 } },
    ] as never);
    vi.mocked(prisma.producto.findMany).mockResolvedValue([{ id: 'p1', precioCosto: 200 }] as never);
    vi.mocked(prisma.stockUbicacion.findMany).mockResolvedValue([{ productoId: 'p1', cantidad: 1 }] as never);
    expect(await getValorInventarioFifoAction()).toMatchObject({
      success: true, data: { valorTotalFifo: 200 },
    });
  });

  it('genera reporte', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.venta.findMany).mockResolvedValue([]);
    vi.mocked(prisma.gastoCompra.findMany).mockResolvedValue([]);
    vi.mocked(prisma.empleado.findMany).mockResolvedValue([]);
    vi.mocked(prisma.merma.findMany).mockResolvedValue([]);
    const r = await getReporteFinancieroAction({ periodo: '2025-05', tipo: 'mensual' });
    expect(r.success).toBe(true);
    expect(expectActionSuccess(r).data!.resumen.totalVentas).toBe(0);
  });
});
