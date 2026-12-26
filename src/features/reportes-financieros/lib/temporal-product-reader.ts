import type { Prisma } from '@/generated/prisma/client';
import { selectTemporalProductFacts, type ProductSaleSource } from './temporal-product-facts';
import type { InstantRange } from './temporal-shift-intervals';

export type TemporalProductReaderDb = Pick<Prisma.TransactionClient, 'venta' | 'devolucionVenta'>;

const saleSelect = {
  ventaId: true,
  estado: true,
  deletedAt: true,
  ventaPadreId: true,
  costoVentaFecha: true,
  puntoDeVentaId: true,
  productoId: true,
  items: { take: 1, select: { id: true } },
} satisfies Prisma.VentaSelect;

type SaleRow = Prisma.VentaGetPayload<{ select: typeof saleSelect }>;

function projectSale(row: SaleRow): ProductSaleSource {
  return {
    ventaId: row.ventaId, estado: row.estado, deletedAt: row.deletedAt,
    ventaPadreId: row.ventaPadreId, costoVentaFecha: row.costoVentaFecha,
    puntoDeVentaId: row.puntoDeVentaId,
    hasProductEvidence: row.productoId !== null || row.items.length > 0,
  };
}

/**
 * Reads documentary facts only. Caller supplies an authorized tenant scope,
 * resolved absolute boundaries and (in service integration) one consistent
 * transaction snapshot. Missing historical dates have no assigned period.
 */
export async function readTemporalProductFacts(
  db: TemporalProductReaderDb,
  tenantId: string,
  { start, endExclusive }: InstantRange,
) {
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(endExclusive.getTime()) || start >= endExclusive) {
    throw new RangeError('Rango de instantes inválido');
  }
  const period = { gte: start, lt: endExclusive };
  const eligible: Prisma.VentaWhereInput = {
    tenantId, ventaPadreId: null, deletedAt: null,
    estado: { in: ['ENTREGADA', 'FACTURADA'] },
    OR: [{ productoId: { not: null } }, { items: { some: {} } }],
  };
  const [sales, returns, undatedSaleDocumentsTenantWide] = await Promise.all([
    db.venta.findMany({
      where: { ...eligible, costoVentaFecha: period },
      select: saleSelect,
    }),
    db.devolucionVenta.findMany({
      where: { tenantId, estado: 'REGISTRADA', createdAt: period, venta: eligible },
      select: {
        devolucionId: true, ventaId: true, estado: true, createdAt: true,
        venta: { select: saleSelect },
      },
    }),
    db.venta.count({ where: { ...eligible, costoVentaFecha: null } }),
  ]);

  const bySale = new Map(sales.map((sale) => [sale.ventaId, projectSale(sale)]));
  for (const refund of returns) {
    if (!bySale.has(refund.ventaId)) bySale.set(refund.ventaId, projectSale(refund.venta));
  }
  const selected = selectTemporalProductFacts([...bySale.values()], returns);
  return {
    ...selected,
    facts: selected.facts.filter(({ at }) => at >= start && at < endExclusive),
    // Diagnostic for all eligible undated sales, not a count in this period.
    // Unresolved parent sales also appear above if encountered in returns.
    undatedSaleDocumentsTenantWide,
  };
}
