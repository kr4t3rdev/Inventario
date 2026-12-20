import type { Prisma } from '@/generated/prisma';

interface MapeoHistorico {
  origenId: string;
  destinoId: string;
  compraId: string;
}

/**
 * @description Inventaría posibles fragmentos y comprueba propuestas sin mover ventas ni stock.
 * @param {Prisma.TransactionClient} tx Cliente de lectura.
 * @param {string} tenantId Empresa propietaria.
 * @param {MapeoHistorico[]} propuestas Identificadores confirmados externamente.
 * @returns Entradas históricas sin lote, impacto y propuesta explícita si existe.
 */
export async function previsualizarFragmentacion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  propuestas: MapeoHistorico[] = [],
) {
  const candidatos = await tx.producto.findMany({
    where: {
      tenantId,
      productoPadreId: { not: null },
      compras: { some: { tenantId, tipoOperacion: 'RESTOCK', lotesRestock: { none: {} } } },
    },
    select: {
      id: true, sku: true, stock: true, esVariante: true, plantillaId: true,
      productoPadreId: true,
      compras: {
        where: { tenantId, tipoOperacion: 'RESTOCK', lotesRestock: { none: {} } },
        select: { compraProductoId: true, estado: true, deletedAt: true, cantidad: true },
      },
      _count: {
        select: {
          ventaItems: { where: { venta: { tenantId } } },
          ventas: { where: { tenantId } },
          stockMoveLines: { where: { tenantId } },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  const destinos = await tx.producto.findMany({
    where: {
      tenantId, id: { in: propuestas.map((p) => p.destinoId) },
      productoPadreId: null, esVariante: false, plantillaId: null,
    },
    select: { id: true },
  });
  const porOrigen = new Map<string, MapeoHistorico>();
  for (const propuesta of propuestas) {
    const origen = candidatos.find((p) => p.id === propuesta.origenId);
    if (!origen || origen.esVariante || origen.plantillaId || porOrigen.has(origen.id) ||
      origen.productoPadreId !== propuesta.destinoId ||
      !destinos.some((p) => p.id === propuesta.destinoId) ||
      !origen.compras.some((c) => c.compraProductoId === propuesta.compraId &&
        !c.deletedAt && c.estado !== 'ANULADA')) {
      throw new Error('MAPEO_HISTORICO_NO_VERIFICABLE');
    }
    porOrigen.set(origen.id, propuesta);
  }
  return candidatos.map((p) => ({ ...p, propuesta: porOrigen.get(p.id) ?? null }));
}
