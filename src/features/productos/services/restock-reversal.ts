import { z } from 'zod';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { comprobarElegibilidadRestock } from './restock-reversal-eligibility';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { revertirMovimientoKardex } from '@/features/inventario/movimientos';
import { recordCostChange, CostChangeReason } from '@/lib/cost-history-utils';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { lockAccountingPeriodVersion } from '@/features/contabilidad/services/accounting-period-version-lock';
import { PeriodoContableService } from '@/lib/services/periodo-contable-service';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';

type Input = { tenantId: string; compraId: string; userId: string; motivo: string };

/** Motor interno: todavía no es Server Action. El futuro llamador debe exigir permiso de gestión. */
export async function anularRestockInterno({ tenantId, compraId, userId, motivo }: Input) {
  if (!tenantId || !compraId || !userId || !motivo.trim() || motivo.length > 500)
    throw new ActionError('La reposición y el motivo de anulación son obligatorios', 'VALIDATION_ERROR');
  const resultado = { id: compraId, estado: 'ANULADA' as const };
  for (let intento = 0; ; intento++) {
    try {
      return await prisma.$transaction(async tx => {
        await acquireAccountingTenantLock(tx, tenantId);
        await lockAccountingPeriodVersion(tx, tenantId);
        const cerrada = await tx.compraProducto.findFirst({ where: { tenantId, compraProductoId: compraId,
          tipoOperacion: 'RESTOCK', estado: 'ANULADA', deletedAt: null },
          include: { gastoCompra: true, cuentaPorPagar: true, lotesRestock: true } });
        if (cerrada) {
          const lote = cerrada.lotesRestock[0];
          const movimientos = await tx.stockMoveLine.findMany({ where: { tenantId, productoId: cerrada.productoId,
            tipoOrigen: 'COMPRA', origenId: cerrada.gastoCompraId ?? '' }, orderBy: { secuencia: 'asc' } });
          const [original, inverso] = movimientos;
          if (lote?.restockReversalSnapshot && lote.cantidadDisponible === 0 && cerrada.gastoCompra?.deletedAt &&
            cerrada.cuentaPorPagar?.deletedAt && movimientos.length === 2 && original && inverso &&
            inverso.secuencia === 'REV-' + original.secuencia && original.cantidad === cerrada.cantidad &&
            inverso.cantidad === -original.cantidad && inverso.costoUnitario.eq(original.costoUnitario) &&
            inverso.ubicacionId === original.ubicacionId && inverso.ubicacionHijaId === original.ubicacionHijaId)
            return resultado;
          throw new ActionError('Anulación histórica sin evidencia verificable', 'RESTOCK_NOT_REVERSIBLE');
        }
        const { compra, lote, deuda, gasto, movimiento, snapshot } = await comprobarElegibilidadRestock(tx, tenantId, compraId);
        const now = new Date();
        const anterior = await PeriodoContableService.resolverPeriodoActivo(compra.fechaCompra, tenantId, undefined, tx);
        const vigente = await PeriodoContableService.resolverPeriodoActivo(now, tenantId, undefined, tx);
        if (!anterior.esWritable || !vigente.esWritable || !anterior.periodo || anterior.periodo.periodoId !== vigente.periodo?.periodoId)
          throw new ActionError('La reposición debe pertenecer al mismo período contable abierto', 'PERIODO_CERRADO');
        // No borrar reconocimiento contable existente: su compensación pertenece a otro circuito.
        const origenId = { in: [compraId, gasto.gastoCompraId, deuda.cuentaPorPagarId] };
        if (await tx.asiento.count({ where: { tenantId, origenId } }) || await tx.shadowPosteoOutbox.count({ where: { tenantId, origenId } }))
          throw new ActionError('La reposición tiene efectos contables formales', 'RESTOCK_NOT_REVERSIBLE');

        const hojas: Array<{ id: string; delta: number }> = [];
        await upsertStockUbicacion(tx, { tenantId, productoId: compra.productoId, tipoUbicacion: 'almacen',
          ubicacionId: snapshot.ubicacionId, ubicacionHijaId: snapshot.ubicacionHijaId, modo: 'increment', delta: -compra.cantidad,
          onDetalleDelta: (id, delta) => hojas.push({ id, delta }) });
        if (hojas.length !== 1 || hojas[0].id !== snapshot.ubicacionHijaId || hojas[0].delta !== -compra.cantidad)
          throw new ActionError('Compensación de hoja incompleta', 'STOCK_DETALLE_INCONSISTENTE');
        const valores = snapshot.before ?? { stock: 0, precioCosto: snapshot.after.precioCosto, precioVenta: snapshot.after.precioVenta };
        await tx.producto.update({ where: { tenantId, id: compra.productoId }, data: valores });
        await recordCostChange(tx, { productoId: compra.productoId, oldPrecioCosto: snapshot.after.precioCosto,
          newPrecioCosto: valores.precioCosto, oldPrecioVenta: snapshot.after.precioVenta, newPrecioVenta: valores.precioVenta,
          reason: CostChangeReason.CORRECTION, changedBy: userId, notes: 'Anulación RESTOCK ' + compraId });
        await revertirMovimientoKardex(tx, { ...movimiento, costoUnitario: movimiento.costoUnitario.toNumber(), tipoOrigen: 'COMPRA', creadoPorId: userId, createdAt: now });
        await tx.lote.update({ where: { tenantId, id: lote.id }, data: { cantidadDisponible: 0 } });
        // Conservar deuda original/moneda y enlaces; el saldo deja de ser exigible por deletedAt.
        await tx.cuentaPorPagar.update({ where: { tenantId, cuentaPorPagarId: deuda.cuentaPorPagarId }, data: { deletedAt: now } });
        await tx.gastoCompra.update({ where: { tenantId, gastoCompraId: gasto.gastoCompraId }, data: { deletedAt: now } });
        // La barrera SQL comprueba esta misma transacción: no basta un UPDATE de estado.
        await tx.compraProducto.update({ where: { tenantId, compraProductoId: compraId, estado: 'PENDIENTE' },
          data: { estado: 'ANULADA', updatedById: userId, descripcion: [compra.descripcion, 'Anulada: ' + motivo.trim()].filter(Boolean).join(' · ') } });
        return resultado;
      }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 15000 });
    } catch (error) {
      if (intento < 2 && isTransactionWriteConflict(error)) continue;
      throw error;
    }
  }
}

export async function anularRestockAutorizado(input: unknown, user: AuthenticatedUser) {
  const tenantId = requireTenant(user);
  requirePermission(user, 'compras.compras.gestionar', 'anular reposiciones');
  const parsed = z.object({ id: z.string().min(1), motivo: z.string().trim().min(1).max(500) }).safeParse(input);
  if (!parsed.success) throw new ActionError('Identificador y motivo obligatorios', 'VALIDATION_ERROR');
  return anularRestockInterno({ tenantId, compraId: parsed.data.id, userId: user.userId, motivo: parsed.data.motivo });
}
