import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from "@/test/action-response";
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    compraDocumento: { findFirst: vi.fn() },
    purchaseAllocation: { findMany: vi.fn() },
  },
}));
import { buildAppliedFxEvidence } from '@/features/contabilidad/domain/fx-evidence';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { getRentabilidadCompraAction } from '@/features/reportes-financieros/actions-rentabilidad-compra';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const u: AuthenticatedUser = {
  userId: 'u1',
  name: 'T',
  email: 't@t.com',
  role: 'admin',
  isActive: true,
  tenantId: 't1',
  tenantRole: 'manager',
};

describe('getRentabilidadCompraAction — ingresos proporcionales a la asignación FIFO', () => {
  beforeEach(() => vi.clearAllMocks());

  it('R30 #225 does not subtract a USD source cost from CUP sale revenue', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.compraDocumento.findFirst).mockResolvedValue({
      compraDocumentoId: 'c1', fechaCompra: new Date('2026-08-01'), moneda: 'USD',
      total: 100, items: [{ compraDocumentoItemId: 'ci1', productoId: 'p1',
        cantidad: 1, precioUnitario: 100, totalLinea: 100 }],
    } as never);
    vi.mocked(prisma.purchaseAllocation.findMany).mockResolvedValue([
      { cantidad: 1, ventaItem: { precioUnitario: 1000, createdAt: new Date('2026-08-10') } },
    ] as never);
    expect(await getRentabilidadCompraAction('c1')).toMatchObject({
      success: false, error: { code: 'VALORIZACION_MONEDA_NO_VERIFICABLE' },
    });
  });

  it('R30 #225 preserves a fully covered direct purchase with valid functional evidence', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    const fechaCompra = new Date('2026-08-01');
    vi.mocked(prisma.compraDocumento.findFirst).mockResolvedValue({
      compraDocumentoId: 'c1', fechaCompra, moneda: 'USD', total: 100,
      items: [{ compraDocumentoItemId: 'ci1', productoId: 'p1',
        cantidad: 1, precioUnitario: 100, totalLinea: 100 }],
    } as never);
    const fx = buildAppliedFxEvidence({ originalAmount: 100, originalCurrency: 'USD',
      functionalCurrency: 'CUP', exchangeRate: 5, convertedAmount: 500,
      rateEffectiveAt: fechaCompra, fxCatalogRateId: 'synthetic-rate', source: 'fifo-allocation' });
    vi.mocked(prisma.purchaseAllocation.findMany).mockResolvedValue([{
      cantidad: 1, costoUnitarioSnapshot: 100, fifoMonedaOrigen: 'USD', fifoFechaFuente: fechaCompra,
      fifoMonedaFuncional: 'CUP', fifoCostoFuncional: 500, fifoTasaCambio: 5,
      fifoFechaTasa: fechaCompra, fifoEvidenciaFx: JSON.stringify({
        ...fx, rawConvertedAmount: 500, rawExchangeRate: 5,
      }),
      ventaItem: { precioUnitario: 1000, createdAt: new Date('2026-08-10') },
    }] as never);
    expect(await getRentabilidadCompraAction('c1')).toMatchObject({
      success: true, data: { compra: { total: 500, monedaOrigen: 'USD' },
        resumen: { totalComprado: 500, costoTotalVendido: 500, gananciaTotal: 500 },
        productos: [{ costoUnitario: 500, costTotal: 500, costoVendido: 500, ingresos: 1000 }] },
    });
  });

  it('calcula ingresos como cantidad asignada × precioUnitario, no el total de la línea completa', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(u);
    vi.mocked(prisma.compraDocumento.findFirst).mockResolvedValue({
      compraDocumentoId: 'c1',
      numeroFactura: 'F-1',
      fechaCompra: new Date('2026-08-01T00:00:00.000Z'),
      total: 600,
      estado: 'COMPLETADA',
      moneda: 'CUP',
      formaPago: 'EFECTIVO',
      proveedor: { vendorId: 'v1', nombre: 'Proveedor' },
    items: [
        {
          compraDocumentoItemId: 'ci1',
          productoId: 'p1',
          cantidad: 10,
          precioUnitario: 60,
          totalLinea: 600,
          producto: { id: 'p1', nombre: 'Arroz' },
        },
      ],
    } as any);

    // Una línea de venta de 10 uds a $100 (total $1000) fue satisfecha en
    // parte (3 uds) por esta compra. El ingreso correcto es 3 × $100 = $300,
    // no el total completo de la línea ($1000).
    vi.mocked(prisma.purchaseAllocation.findMany).mockResolvedValue([
      {
        cantidad: 3,
        ventaItem: {
          precioUnitario: 100,
          total: 1000,
          createdAt: new Date('2026-08-10T00:00:00.000Z'),
        },
      } as any,
    ]);

    const r = await getRentabilidadCompraAction('c1');

    expect(r.success).toBe(true);
    const producto = expectActionSuccess(r).data!.productos[0];
    expect(producto.unidadesVendidas).toBe(3);
    expect(producto.ingresos).toBe(300);
    expect(producto.costoVendido).toBe(180);
    expect(producto.ganancia).toBe(120);
    expect(producto.margen).toBe(40);
    expect(expectActionSuccess(r).data!.resumen.totalVendido).toBe(300);
    expect(expectActionSuccess(r).data!.resumen.costoTotalVendido).toBe(180);
    expect(expectActionSuccess(r).data!.resumen.gananciaTotal).toBe(120);
  });
});