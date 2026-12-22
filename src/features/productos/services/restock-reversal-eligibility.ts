import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { verifyAppliedFxEvidence } from '@/features/contabilidad/domain/fx-evidence';

const id = z.string().min(1);
const valores = z.object({ stock: z.number().int().nonnegative(), precioCosto: z.number().nonnegative(), precioVenta: z.number().int().nonnegative() });
const snapshotSchema = z.object({
  version: z.literal(1), sourceProductId: id, movimientoId: id, ubicacionId: id, ubicacionHijaId: id,
  before: valores.nullable(),
  hoja: z.object({ id, cantidad: z.number().int().nonnegative(), reservada: z.number().int().nonnegative(), disponible: z.number().int().nonnegative(), updatedAt: z.string() }),
  after: valores.extend({ updatedAt: z.string(), unidadId: id.nullable(), productoPadreId: id.nullable() }),
});
function rechazar(motivo: string): never {
  throw new ActionError('Reposición no reversible: ' + motivo, 'RESTOCK_NOT_REVERSIBLE');
}

/** Preflight interno: los locks solo son válidos dentro de la misma transacción que compensará.
 * No es una autorización persistente ni cambia documentos o saldos. La futura acción debe usar
 * aislamiento serializable, manejar conflictos y conservar el guard SQL de anulación.
 */
export async function comprobarElegibilidadRestock(tx: Prisma.TransactionClient, tenantId: string, compraId: string) {
  const [bloqueado] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT p.id FROM "Producto" p JOIN "CompraProducto" c ON c."tenantId" = p."tenantId" AND c."productoId" = p.id
    WHERE c."tenantId" = ${tenantId} AND c."compraProductoId" = ${compraId} AND c."tipoOperacion" = 'RESTOCK' FOR UPDATE OF p`;
  if (!bloqueado) throw new ActionError('Reposición no encontrada', 'NOT_FOUND');
  const productoId = bloqueado.id;
  const [fuente] = await tx.$queryRaw<Array<{ loteId: string }>>`
    SELECT l.id AS "loteId" FROM "CompraProducto" c
      JOIN "Lote" l ON l."tenantId" = c."tenantId" AND l."restockId" = c."compraProductoId" AND l."productoId" = c."productoId"
      JOIN "GastoCompra" g ON g."tenantId" = c."tenantId" AND g."gastoCompraId" = c."gastoCompraId" AND g."productoId" = c."productoId"
      JOIN "CuentaPorPagar" d ON d."tenantId" = c."tenantId" AND d."cuentaPorPagarId" = c."cuentaPorPagarId" AND d."gastoCompraId" = g."gastoCompraId"
    WHERE c."tenantId" = ${tenantId} AND c."compraProductoId" = ${compraId} AND c."productoId" = ${productoId}
    AND c."tipoOperacion" = 'RESTOCK' AND c."deletedAt" IS NULL AND c.estado = 'PENDIENTE' AND c."formaPago" = 'PAGO_PARCIAL'
    FOR UPDATE OF c,l,g,d`;
  if (!fuente) rechazar('falta procedencia o la compra no está pendiente de pago');
  await tx.$queryRaw`SELECT id FROM "StockUbicacion" WHERE "tenantId" = ${tenantId} AND "productoId" = ${productoId} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "StockUbicacionDetalle" WHERE "tenantId" = ${tenantId} AND "productoId" = ${productoId} ORDER BY id FOR UPDATE`;

  const compra = await tx.compraProducto.findFirstOrThrow({ where: { tenantId, compraProductoId: compraId },
    include: { producto: true, gastoCompra: { include: { reconciliaciones: true } },
      cuentaPorPagar: { include: { pagos: true, reconciliaciones: true, deudaCash: true } }, anticipo: true } });
  const { producto, gastoCompra: gasto, cuentaPorPagar: deuda } = compra;
  const lote = await tx.lote.findFirstOrThrow({ where: { tenantId, id: fuente.loteId, restockId: compraId, productoId } });
  const parsed = snapshotSchema.safeParse(lote.restockReversalSnapshot);
  if (!parsed.success) rechazar('evidencia histórica incompleta');
  const s = parsed.data, n = compra.cantidad;
  if (n <= 0 || !compra.total.eq(compra.precioUnitario.times(n)) || lote.cantidadInicial !== n || lote.cantidadDisponible !== n ||
    !lote.costoRestock?.eq(compra.precioUnitario) || !lote.monedaRestock || lote.createdAt.getTime() !== compra.fechaCompra.getTime() ||
    !gasto || gasto.deletedAt || gasto.vendorId !== compra.proveedorId || gasto.cantidad !== n || !gasto.precioUnitario.eq(compra.precioUnitario) ||
    !gasto.total.eq(compra.total) || gasto.fechaCompra.getTime() !== compra.fechaCompra.getTime() || gasto.reconciliaciones.length ||
    !deuda || deuda.deletedAt || deuda.estado !== 'PENDIENTE' || deuda.proveedorId !== compra.proveedorId || deuda.tipo !== 'compra' ||
    !deuda.montoPagado.eq(0) || !deuda.montoPagadoFuncional?.eq(0) || !deuda.saldoPendiente.eq(deuda.montoDeuda) ||
    !deuda.montoDeudaFuncional?.eq(compra.total) || deuda.monedaFuncional !== lote.monedaRestock || deuda.monedaOriginal !== deuda.moneda ||
    deuda.pagos.length || deuda.reconciliaciones.length || deuda.deudaCash || compra.anticipo ||
    !verifyAppliedFxEvidence({ ...deuda, originalAmount: Number(deuda.montoDeuda), originalCurrency: deuda.moneda,
      functionalCurrency: deuda.monedaFuncional, convertedAmount: Number(deuda.montoDeudaFuncional), exchangeRate: Number(deuda.tasaCambio) }))
    rechazar('lote, gasto, deuda o evidencia monetaria incompatible');
  if (await tx.anticipoMovimiento.count({ where: { documentoDestinoId: compraId, contexto: 'COMPRA_PRODUCTO', anticipo: { tenantId } } }))
    rechazar('anticipo registrado');
  if (s.before ? s.sourceProductId !== productoId || s.after.stock !== s.before.stock + n :
      s.sourceProductId === productoId || s.after.productoPadreId !== s.sourceProductId || s.after.stock !== n)
    rechazar('identidad o cantidad de origen incompatible');
  if (producto.almacenId !== s.ubicacionId || producto.stock !== s.after.stock ||
    producto.precioCosto !== s.after.precioCosto || producto.precioVenta !== s.after.precioVenta ||
    producto.updatedAt.toISOString() !== s.after.updatedAt || producto.unidadId !== s.after.unidadId || producto.productoPadreId !== s.after.productoPadreId)
    rechazar('producto modificado desde la reposición');

  const movimiento = await tx.stockMoveLine.findFirst({ where: { tenantId, id: s.movimientoId, productoId,
    tipoOrigen: 'COMPRA', origenId: gasto.gastoCompraId, tipoUbicacion: 'almacen', ubicacionId: s.ubicacionId, ubicacionHijaId: s.ubicacionHijaId,
    cantidad: n, costoUnitario: compra.precioUnitario, costoTotal: compra.total } });
  if (!movimiento || movimiento.createdAt.getTime() !== compra.fechaCompra.getTime()) rechazar('Kardex original no verificable');
  const registro = await tx.auditoriaMovimientoInventario.findFirst({ where: { tenantId, movimientoId: movimiento.id, productoId,
    tipoUbicacion: 'almacen', ubicacionId: s.ubicacionId, cantidad: n } });
  if (!registro) rechazar('sin auditoría del movimiento');
  const escrituras = await tx.auditoriaEscrituraInventario.findMany({ where: { tenantId, productoId, transaccion: registro.transaccion } });
  const escritura = escrituras[0];
  if (escrituras.length !== 1 || escritura.tipoUbicacion !== 'almacen' || escritura.ubicacionId !== s.ubicacionId ||
    escritura.cantidadDespues === null || escritura.cantidadDespues - (escritura.cantidadAntes ?? 0) !== n ||
    await tx.auditoriaEscrituraInventario.count({ where: { tenantId, productoId, secuencia: { gt: escritura.secuencia } } }) ||
    await tx.auditoriaMovimientoInventario.count({ where: { tenantId, productoId, secuencia: { gt: registro.secuencia } } }))
    rechazar('escrituras o movimientos posteriores, aunque el saldo neto coincida');

  const stocks = await tx.stockUbicacion.findMany({ where: { tenantId, productoId } });
  const detalles = await tx.stockUbicacionDetalle.findMany({ where: { tenantId, productoId } });
  const stock = stocks.find(x => x.id === escritura.stockId);
  const detalle = detalles.find(x => x.almacenId === s.ubicacionId && x.ubicacionHijaId === s.ubicacionHijaId);
  if (!stock || stock.cantidad !== escritura.cantidadDespues || stock.cantidadDisponible < n || !detalle || detalle.cantidadDisponible < n ||
    detalle.id !== s.hoja.id || detalle.cantidad !== s.hoja.cantidad || detalle.cantidadReservada !== s.hoja.reservada ||
    detalle.cantidadDisponible !== s.hoja.disponible || detalle.updatedAt.toISOString() !== s.hoja.updatedAt ||
    stocks.some(x => x.cantidadReservada !== 0 || x.cantidadDisponible !== x.cantidad || x.cantidad < 0 ||
      (x.tipoUbicacion !== 'almacen' ? x.cantidad !== 0 :
        detalles.filter(d => d.almacenId === x.ubicacionId).reduce((sum, d) => sum + d.cantidad, 0) !== x.cantidad)) ||
    detalles.some(x => x.cantidadReservada !== 0 || x.cantidadDisponible !== x.cantidad || x.cantidad < 0 ||
      !stocks.some(y => y.tipoUbicacion === 'almacen' && y.ubicacionId === x.almacenId)) ||
    stocks.reduce((sum, x) => sum + x.cantidad, 0) !== producto.stock)
    rechazar('saldo físico, reserva o desglose incompatible');
  if (!await tx.ubicacion.findFirst({ where: { tenantId, id: s.ubicacionHijaId, almacenId: s.ubicacionId, children: { none: {} } } }) ||
    await tx.purchaseAllocation.count({ where: { tenantId, OR: [{ restockId: compraId }, { loteId: lote.id }] } }) ||
    await tx.ventaItem.count({ where: { productoId, venta: { tenantId }, updatedAt: { gte: compra.fechaCompra } } }) ||
    await tx.venta.count({ where: { tenantId, productoId, updatedAt: { gte: compra.fechaCompra } } }) ||
    await tx.conteoLinea.count({ where: { tenantId, productoId, conteo: { tenantId, estado: { in: ['BORRADOR', 'CONTEO_1', 'CONTEO_2'] } } } }))
    rechazar('hoja, venta, consumo o conteo activo incompatible');
  return { compra, lote, deuda, gasto, movimiento, stock, detalle, snapshot: s };
}
