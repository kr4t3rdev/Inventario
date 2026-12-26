import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/prisma', () => ({ prisma: { venta: { findMany: vi.fn() }, gastoCompra: { findMany: vi.fn() }, empleado: { findMany: vi.fn() }, merma: { findMany: vi.fn() }, compraDocumentoItem: { findMany: vi.fn() }, purchaseAllocation: { groupBy: vi.fn() }, producto: { findMany: vi.fn() }, stockUbicacion: { findMany: vi.fn() } } }));
vi.mock('@/features/reportes-financieros/lib/temporal-document-service', () => ({ readTemporalDocumentSummary: vi.fn() }));
import { readTemporalDocumentSummary } from '@/features/reportes-financieros/lib/temporal-document-service';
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

  it('genera el resumen temporal documental en el flujo de reporte existente', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    const range = { start: '2025-05-01', endExclusive: '2025-06-01' };
    const summary = {
      range: { ...range, timeZone: 'America/Havana' },
      documents: { saleCount: 0, returnCount: 0, dayScope: 'OBSERVED_DATES_ONLY' as const, saleDays: [], returnDays: [] },
      money: {
        periodCoverage: 'NOT_CERTIFIED' as const,
        original: { coverage: 'NO_DOCUMENTS' as const, currencies: [] },
        functional: { coverage: 'NO_DOCUMENTS' as const, currencies: [] },
      },
    };
    vi.mocked(readTemporalDocumentSummary).mockResolvedValue(summary);
    const r = await getReporteFinancieroAction({ tipo: 'temporal-documental', ...range });
    expect(r).toEqual({ success: true, data: { tipo: 'temporal-documental', ...summary } });
    expect(readTemporalDocumentSummary).toHaveBeenCalledWith(prisma, 't1', range);
    expect(prisma.venta.findMany).not.toHaveBeenCalled();
    expect(prisma.gastoCompra.findMany).not.toHaveBeenCalled();
  });

  it('genera reporte', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.venta.findMany).mockResolvedValue([]);
    vi.mocked(prisma.gastoCompra.findMany).mockResolvedValue([]);
    vi.mocked(prisma.empleado.findMany).mockResolvedValue([]);
    vi.mocked(prisma.merma.findMany).mockResolvedValue([]);
    const r = await getReporteFinancieroAction({ periodo: '2025-05', tipo: 'mensual' });
    expect(r.success).toBe(true);
    expect(expectActionSuccess(r).data).toMatchObject({ resumen: { totalVentas: 0 } });
    expect(readTemporalDocumentSummary).not.toHaveBeenCalled();
  });
});
