import { lockSaleMutation } from '@/features/ventas/services/sale-mutation-lock';
import { lockShiftRow } from '@/features/turnos-pos/shift-lock';
import { lockInventoryProducts } from '@/lib/services/inventory-product-lock';
import { repartirCostoMovimiento } from '@/features/inventario/costo-movimiento';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { captureCurrentMoneySnapshot } from '@/features/reportes-financieros/lib/temporal-money-snapshot-capture';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';
import { ActionError } from '@/lib/server-actions';
import {
  hasFeature,
  hasPermission,
  requireFeature,
  requirePermission,
  requireTenant,
} from '@/lib/services/tenant-scope';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento, getMovimientosDeOrigen } from '@/features/inventario/movimientos';
import {
  restaurarAllocacionesFifo,
  valorarCostoFifoFuentes,
  type FuenteCostoFifo,
} from '@/lib/services/fifo-allocation';
import { createAnticipoDevolucion } from '@/lib/services/anticipos-workflow';
import { revertirCompraEnPerfil } from '@/features/crm/services/cdp-reversion-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';
import { emitirDevolucionVenta } from '@/features/contabilidad-formal/services/sale-return-posting-service';
import {
  calcularMontosDevolucion,
  resolverTratamientoFinanciero,
} from '@/features/ventas/services/devolucion-calculo';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { registrarDevolucionSchema } from '@/features/ventas/schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { RegistrarDevolucionInput } from '@/features/ventas/schemas';

const VENTA_DEVOLUCION_SELECT = {
  ventaId: true,
  tenantId: true,
  estado: true,
  deletedAt: true,
  puntoDeVentaId: true,
  clienteId: true,
  descuento: true,
  total: true,
  factura: { select: { idFactura: true, tasaCambio: true } },
  items: {
    select: {
      id: true,
      productoId: true,
      cantidad: true,
      precioUnitario: true,
      total: true,
      producto: {
        select: { almacenId: true, precioCosto: true, tenantId: true },
      },
    },
  },
} as const;

type VentaParaDevolucion = Prisma.VentaGetPayload<{
  select: typeof VENTA_DEVOLUCION_SELECT;
}>;

export interface ResultadoDevolucion {
  devolucionId: string;
  notaCreditoId: string | null;
  total: number;
  aplicadoCxc: number;
  saldoFavor: number;
  reembolso: number;
  repetida?: boolean;
}

/**
 * @description Guarda de admisión de la devolución: la venta debe existir en el
 * tenant, estar activa y con mercancía efectivamente entregada (PVE).
 * @param {VentaParaDevolucion | null} venta - Venta cargada con tenant.
 * @param {string} tenantId - Tenant activo.
 */
function assertVentaDevolvible(
  venta: VentaParaDevolucion | null,
  tenantId: string,
): asserts venta is VentaParaDevolucion {
  if (!venta || venta.tenantId !== tenantId) {
    throw new ActionError('Venta no encontrada', 'NOT_FOUND');
  }
  if (venta.deletedAt || venta.estado === 'ANULADA') {
    throw new ActionError('La venta está anulada.', 'VALIDATION_ERROR');
  }
  if (venta.estado !== 'ENTREGADA' && venta.estado !== 'FACTURADA') {
    throw new ActionError(
      'Solo se pueden devolver ventas entregadas o facturadas.',
      'DEVOLUCION_NO_APLICA',
    );
  }
}

// La selección se consolida igual que el cálculo de la devolución: orden
// y fragmentación de una misma línea no cambian la intención del reintento.
function consolidarSeleccion(items: RegistrarDevolucionInput['items']): Map<string, number> {
  const total = new Map<string, number>();
  for (const { ventaItemId, cantidad } of items) {
    total.set(ventaItemId, (total.get(ventaItemId) ?? 0) + cantidad);
  }
  return total;
}

/**
 * @description Servicio transaccional de devoluciones de venta (DNC).
 */
export const DevolucionVentaService = {
  /**
   * @description Registra una devolución parcial o total: reintegra stock a la
   * ubicación origen, restaura allocations FIFO (costo ponderado), emite la
   * nota de crédito con serie NC- (si el plan factura) y aplica la cascada
   * financiera (CxC → saldo a favor / reembolso). Idempotente por clave.
   * @param {object} params - Input validado y usuario autenticado.
   * @returns {Promise<ResultadoDevolucion>} Resumen de la devolución.
   */
  async registrar({
    input,
    user,
  }: {
    input: RegistrarDevolucionInput;
    user: AuthenticatedUser;
  }): Promise<ResultadoDevolucion> {
    requireFeature(user, 'ventas-pos', 'registrar devoluciones');
    requirePermission(user, 'ventas.devolucion.registrar', 'registrar devoluciones');
    const tenantId = requireTenant(user);
    const parsed = registrarDevolucionSchema.parse(input);
    const seleccion = consolidarSeleccion(parsed.items);

    // La comprobación se usa antes de la transacción, bajo su bloqueo y al
    // resolver una carrera por la clave única una vez terminada la transacción.
    const buscarRepetida = async (
      db: Pick<Prisma.TransactionClient, 'devolucionVenta'> = prisma,
    ): Promise<ResultadoDevolucion | null> => {
      const existente = await db.devolucionVenta.findFirst({
        where: { tenantId, idempotencyKey: parsed.idempotencyKey },
        select: {
          devolucionId: true,
          ventaId: true,
          motivo: true,
          preferenciaFinancieraSolicitada: true,
          items: { select: { ventaItemId: true, cantidad: true } },
          facturaNotaCreditoId: true,
          total: true,
          montoAplicadoCxc: true,
          montoSaldoFavor: true,
          montoReembolsado: true,
        },
      });
      if (!existente) return null;
      if (existente.ventaId !== parsed.ventaId) {
        throw new ActionError(
          'La clave de idempotencia ya fue usada para otra venta.',
          'IDEMPOTENCIA_CONFLICTO',
        );
      }
      // En registros antiguos, un excedente pagado revela la preferencia
      // original. Si todo se aplicó a CxC, no es posible deducirla.
      const preferencia = existente.preferenciaFinancieraSolicitada
        ?? (existente.montoReembolsado > 0 ? 'REEMBOLSO_EFECTIVO'
          : existente.montoSaldoFavor > 0 ? 'SALDO_FAVOR' : null);
      if (
        preferencia !== parsed.preferenciaFinanciera
        || existente.motivo !== parsed.motivo
        || existente.items.length !== seleccion.size
        || existente.items.some(({ ventaItemId, cantidad }) => seleccion.get(ventaItemId) !== cantidad)
      ) {
        throw new ActionError(
          'La clave ya fue usada para otra solicitud o no se puede verificar. Revisa la devolución registrada.',
          'IDEMPOTENCIA_CONFLICTO',
        );
      }
      return {
        devolucionId: existente.devolucionId,
        notaCreditoId: existente.facturaNotaCreditoId,
        total: existente.total,
        aplicadoCxc: existente.montoAplicadoCxc,
        saldoFavor: existente.montoSaldoFavor,
        reembolso: existente.montoReembolsado,
        repetida: true,
      };
    };
    const repetida = await buscarRepetida();
    if (repetida) return repetida;

    const venta = await prisma.venta.findUnique({
      where: { ventaId: parsed.ventaId },
      select: VENTA_DEVOLUCION_SELECT,
    });
    assertVentaDevolvible(venta, tenantId);

    for (let intento = 1; intento <= 3; intento++) {
      try {
        return await prisma.$transaction(
      async (tx) => {
        await lockSaleMutation(tx, tenantId, parsed.ventaId);
        // Bloquear antes de inventario para mantener el mismo orden de adquisición que las ventas.
        const candidatoTurno = await tx.turnoPuntoVenta.findFirst({
          where: { tenantId, puntoDeVentaId: venta.puntoDeVentaId, estado: 'ABIERTO' },
          select: { id: true },
        });
        if (candidatoTurno) await lockShiftRow(tx, tenantId, candidatoTurno.id);
        const turnoAbierto = candidatoTurno ? await tx.turnoPuntoVenta.findFirst({
          where: { id: candidatoTurno.id, tenantId, puntoDeVentaId: venta.puntoDeVentaId, estado: 'ABIERTO' },
          select: { id: true },
        }) : null;

        await tx.$queryRaw`
          SELECT "ventaId" FROM "Venta"
          WHERE "ventaId" = ${parsed.ventaId} AND "tenantId" = ${tenantId}
          FOR UPDATE
        `;

        const replay = await buscarRepetida(tx);
        if (replay) return replay;

        const actual = await tx.venta.findUnique({
          where: { ventaId: parsed.ventaId },
          select: VENTA_DEVOLUCION_SELECT,
        });
        assertVentaDevolvible(actual, tenantId);
        if (actual.puntoDeVentaId !== venta.puntoDeVentaId) {
          throw new ActionError('El punto de venta cambió durante la devolución', 'CONFLICT');
        }

        // Devoluciones previas activas (para disponibilidad por ítem).
        const previas = await tx.devolucionVentaItem.findMany({
          where: {
            devolucion: { tenantId, ventaId: parsed.ventaId, estado: 'REGISTRADA' },
          },
          select: { ventaItemId: true, cantidad: true },
        });

        const descuentoYaDevuelto = await tx.devolucionVenta.aggregate({
          where: { tenantId, ventaId: parsed.ventaId, estado: 'REGISTRADA' },
          _sum: { descuento: true },
        });

        const montos = calcularMontosDevolucion({
          itemsVenta: actual.items,
          descuentoVenta: actual.descuento ?? 0,
          descuentoYaDevuelto: descuentoYaDevuelto._sum.descuento ?? 0,
          devolucionesPrevias: previas,
          seleccion: parsed.items,
        });

        const tasaCambio = actual.factura?.tasaCambio != null
          ? Number(actual.factura.tasaCambio)
          : 1;

        // 1) Persistir la devolución con sus líneas.
        const devolucion = await tx.devolucionVenta.create({
          data: {
            tenantId,
            ventaId: actual.ventaId,
            estado: 'REGISTRADA',
            motivo: parsed.motivo,
            preferenciaFinancieraSolicitada: parsed.preferenciaFinanciera,
            subtotal: montos.subtotal,
            descuento: montos.descuento,
            total: montos.total,
            moneda: 'CUP',
            tasaCambio,
            idempotencyKey: parsed.idempotencyKey,
            createdById: user.userId,
          },
        });

        // Retorno documental en centavos y moneda del propio registro. La
        // tasa de factura origen no acredita el FX analítico de esta fecha.
        await captureCurrentMoneySnapshot(tx, {
          tenantId, kind: 'RETURN', id: devolucion.devolucionId, saleId: devolucion.ventaId,
          documentEffectiveAt: devolucion.createdAt, sourceRecordedAt: devolucion.createdAt, capturedAt: new Date(),
          source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: `devolucion-venta-service:${devolucion.devolucionId}`,
          scope: 'UNVERIFIED', currency: devolucion.moneda, scale: 2, totalMinor: String(devolucion.total),
          merchandiseSubtotalMinor: null, combinedDiscountMinor: null, taxMinor: null, transportMinor: null,
        });

        // 2) Efectos de inventario por línea (stock, kardex, FIFO parcial).
        await lockInventoryProducts(tx, tenantId, actual.items.map(item => item.productoId));
        const ventaItemPorId = new Map(actual.items.map((i) => [i.id, i]));
        const movimientosOriginales = await getMovimientosDeOrigen(tx, { tenantId, tipoOrigen: 'VENTA', origenId: actual.ventaId });
        // Las fuentes del costo restituido se valoran después del recorrido,
        // en moneda funcional, con la misma evidencia que el devengo original.
        const fuentesCostoDevuelto: FuenteCostoFifo[] = [];
        let coberturaFifoCompleta = true;
        for (const [idx, item] of montos.items.entries()) {
          const origen = ventaItemPorId.get(item.ventaItemId);
          if (!origen) {
            throw new ActionError(
              `El ítem ${item.ventaItemId} no pertenece a la venta.`,
              'ITEM_NO_PERTENECE',
            );
          }
          if (origen.producto.tenantId !== tenantId)
            throw new ActionError('Producto de venta no verificable', 'KARDEX_NO_CERTIFICADO');
          const historial = movimientosOriginales.filter(m => m.productoId === origen.productoId);
          const original = historial[0];
          if (original && (historial.some(m => m.cantidad >= 0 || m.secuencia.startsWith('REV-') ||
            m.tipoUbicacion !== original.tipoUbicacion || m.ubicacionId !== original.ubicacionId || m.ubicacionHijaId !== original.ubicacionHijaId) ||
            (actual.puntoDeVentaId ? original.tipoUbicacion !== 'punto_venta' || original.ubicacionId !== actual.puntoDeVentaId
              : original.tipoUbicacion !== 'almacen' || !original.ubicacionHijaId)))
            throw new ActionError('La ubicación de devolución no coincide con el Kardex de venta', 'KARDEX_NO_CERTIFICADO');
          const { restaurado, costoTotal, fuentes } = await restaurarAllocacionesFifo(tx, {
            tenantId,
            ventaItemId: item.ventaItemId,
            cantidad: item.cantidad,
          });
          fuentesCostoDevuelto.push(...fuentes);
          if (restaurado !== item.cantidad) coberturaFifoCompleta = false;
          // El costo auditado conserva los centavos (25.50, no 26): el
          // promedio ponderado se calcula con Decimal a 4 decimales.
          // El Kardex conserva el total original, incluso si el promedio no termina.
          const costoUnitarioDevolucion =
            restaurado > 0
              ? new Prisma.Decimal(costoTotal).div(restaurado).toDecimalPlaces(4)
              : new Prisma.Decimal(origen.producto.precioCosto);
          const valorKardex = restaurado === item.cantidad ? costoTotal : costoUnitarioDevolucion.times(item.cantidad).toNumber();

          const ubicacion = original
            ? { tipoUbicacion: original.tipoUbicacion as 'punto_venta' | 'almacen', ubicacionId: original.ubicacionId, ubicacionHijaId: original.ubicacionHijaId }
            : actual.puntoDeVentaId
              ? { tipoUbicacion: 'punto_venta' as const, ubicacionId: actual.puntoDeVentaId, ubicacionHijaId: undefined }
              : origen.producto.almacenId
                ? { tipoUbicacion: 'almacen' as const, ubicacionId: origen.producto.almacenId, ubicacionHijaId: undefined }
                : null;
          if (!ubicacion) {
            throw new ActionError(
              'No se pudo determinar la ubicación donde entra la mercancía devuelta.',
              'UBICACION_INVALIDA',
            );
          }

          await tx.devolucionVentaItem.create({
            data: {
              devolucionId: devolucion.devolucionId,
              ventaItemId: item.ventaItemId,
              productoId: origen.productoId,
              cantidad: item.cantidad,
              precioUnitario: item.precioUnitario,
              total: item.total,
              costoUnitarioDevolucion,
              tipoUbicacion: ubicacion.tipoUbicacion,
              ubicacionId: ubicacion.ubicacionId,
            },
          });

          await upsertStockUbicacion(tx, {
            tenantId,
            productoId: origen.productoId,
            tipoUbicacion: ubicacion.tipoUbicacion,
            ubicacionId: ubicacion.ubicacionId,
            ...(ubicacion.ubicacionHijaId ? { ubicacionHijaId: ubicacion.ubicacionHijaId } : {}),
            modo: 'increment',
            delta: item.cantidad,
          });
          for (const [n, porcion] of repartirCostoMovimiento(item.cantidad, valorKardex).entries()) {
            await registrarMovimiento(tx, {
              tenantId,
              productoId: origen.productoId,
              tipoOrigen: 'VENTA',
              origenId: devolucion.devolucionId,
              tipoUbicacion: ubicacion.tipoUbicacion,
              ubicacionId: ubicacion.ubicacionId,
              ...(ubicacion.ubicacionHijaId ? { ubicacionHijaId: ubicacion.ubicacionHijaId } : {}),
              ...porcion,
              secuencia: n === 0 ? `ITEM-${idx}` : `ITEM-${idx}-COSTO-${n}`,
              creadoPorId: user.userId,
            });
          }
        }

        // 3) Nota de crédito (solo con feature de facturación y cliente,
        //    evaluado con la lectura post-lock de la venta).
        let notaCreditoId: string | null = null;
        const clienteNc = actual.clienteId;
        const emitirNc = hasFeature(user, 'facturacion') && clienteNc != null;
        if (emitirNc && clienteNc) {
          // upsert como ordena el design: dos NC simultáneas del mismo tenant no
          // compiten por crear la serie (evita el P2002 del find-then-create).
          const serie = await tx.serieFacturacion.upsert({
            where: { tenantId_prefijo: { tenantId, prefijo: 'NC' } },
            create: {
              tenantId,
              prefijo: 'NC',
              descripcion: 'Notas de crédito',
              consecutivo: 1,
              esPorDefecto: false,
            },
            update: {},
          });
          const updatedSerie = await tx.serieFacturacion.update({
            where: { serieId: serie.serieId },
            data: { consecutivo: { increment: 1 } },
          });
          const numeroFactura = `NC-${String(updatedSerie.consecutivo - 1).padStart(6, '0')}`;

          const notaCredito = await tx.factura.create({
            data: {
              tenantId,
              serieId: serie.serieId,
              numeroConsecutivo: updatedSerie.consecutivo - 1,
              numeroFactura,
              tipoDocumento: 'NOTA_CREDITO',
              clienteId: clienteNc,
              subtotal: montos.subtotal,
              descuento: montos.descuento,
              total: montos.total,
              tasaCambio,
              estado: 'PAGADA',
              observaciones: `Nota de crédito por devolución de la venta ${actual.ventaId}`,
              creadoPor: user.userId || 'sistema',
            },
          });
          notaCreditoId = notaCredito.idFactura;
        }

        // 4) Cascada financiera.
        const cuentasPorCobrar = await tx.cuentaPorCobrar.findMany({
          where: {
            tenantId,
            estado: { not: 'ANULADA' },
            OR: [
              { facturaId: parsed.ventaId },
              ...(actual.factura?.idFactura
                ? [{ facturaId: actual.factura.idFactura }]
                : []),
            ],
          },
          select: { id: true, montoDeuda: true, montoPagado: true },
          orderBy: { createdAt: 'asc' },
        });
        const saldoCxc = cuentasPorCobrar.reduce(
          (sum, c) => sum + Math.max(Number(c.montoDeuda) - Number(c.montoPagado), 0),
          0,
        );



        const finanzas = resolverTratamientoFinanciero({
          total: montos.total,
          saldoCxc,
          preferencia: parsed.preferenciaFinanciera,
          hayTurnoAbierto: turnoAbierto != null,
          puedeReembolsar: hasPermission(user, 'ventas.devolucion.reembolso'),
          hayCliente: actual.clienteId != null,
        });

        // 4a) Reducción de CxC (montoPagado += aplicado; montoDeuda intacto).
        let pendienteCxc = finanzas.aplicadoCxc;
        for (const cxc of cuentasPorCobrar) {
          if (pendienteCxc <= 0) break;
          const saldo = Math.max(Number(cxc.montoDeuda) - Number(cxc.montoPagado), 0);
          const aplicar = Math.min(pendienteCxc, saldo);
          if (aplicar <= 0) continue;
          const nuevoPagado = Number(cxc.montoPagado) + aplicar;
          await tx.cuentaPorCobrar.update({
            where: { id: cxc.id },
            data: {
              montoPagado: nuevoPagado,
              estado: nuevoPagado >= Number(cxc.montoDeuda) ? 'PAGADA' : 'PARCIAL',
            },
          });
          pendienteCxc -= aplicar;
        }

        // 4b) Saldo a favor como anticipo ligado a la NC.
        let anticipoId: string | null = null;
        if (finanzas.saldoFavor > 0) {
          const anticipo = await createAnticipoDevolucion(tx, {
            tenantId,
            clienteId: actual.clienteId,
            monto: finanzas.saldoFavor,
            moneda: 'CUP',
            facturaId: notaCreditoId,
            devolucionId: devolucion.devolucionId,
            usuarioId: user.userId,
          });
          anticipoId = anticipo.anticipoId;
        }

        // Capa de contabilidad formal: la devolución revierte el ingreso de la
        // venta y repone la mercadería. El costo FIFO repuesto se valora en
        // moneda funcional y queda persistido para que el replay histórico
        // reconstruya el mismo asiento sin recalcular tasas.
        const costoDevuelto = coberturaFifoCompleta ? (await valorarCostoFifoFuentes(tx, tenantId, fuentesCostoDevuelto)).montoFuncional : null;

        await tx.devolucionVenta.update({
          where: { devolucionId: devolucion.devolucionId },
          data: {
            facturaNotaCreditoId: notaCreditoId,
            anticipoId,
            turnoReembolsoId: finanzas.reembolso > 0 ? turnoAbierto?.id ?? null : null,
            montoAplicadoCxc: finanzas.aplicadoCxc,
            montoSaldoFavor: finanzas.saldoFavor,
            montoReembolsado: finanzas.reembolso,
            costoFifoFuncional: costoDevuelto,
          },
        });

        // El asiento consume el desglose que el writer ya resolvió (cuentas por
        // cobrar, anticipo y reembolso) y el costo FIFO repuesto.
        await emitirDevolucionVenta(
          tx,
          { tenantId, userId: user.userId },
          {
            devolucionId: devolucion.devolucionId,
            fecha: devolucion.createdAt,
            monto: montos.total,
            moneda: devolucion.moneda,
            montoAplicadoCxc: finanzas.aplicadoCxc,
            montoSaldoFavor: finanzas.saldoFavor,
            montoReembolsado: finanzas.reembolso,
            costoFifo: costoDevuelto,
            tasaCambio,
            descripcion: `Devolucion de la venta ${actual.ventaId}`,
            referencia: parsed.idempotencyKey,
          },
        );

        if (actual.clienteId) {
          await revertirPuntosDeCompra(tx, {
            tenantId, ventaId: actual.ventaId, origen: 'DEVOLUCION', devolucionId: devolucion.devolucionId,
          }, hasFeature(user, 'automatizacion-triggers') || hasFeature(user, 'automatizacion-webhooks'));
          await revertirCompraEnPerfil(tx, {
            tenantId, ventaId: actual.ventaId, origen: 'DEVOLUCION', devolucionId: devolucion.devolucionId,
          });
        }

        await AuditLogService.logStrict(
          {
            accion: 'EXECUTE',
            entidad: 'VENTA',
            entidadId: parsed.ventaId,
            usuarioId: user.userId,
            detalles: {
              tipo: 'DEVOLUCION_REGISTRADA',
              devolucionId: devolucion.devolucionId,
              notaCreditoId,
              total: montos.total,
              aplicadoCxc: finanzas.aplicadoCxc,
              saldoFavor: finanzas.saldoFavor,
              reembolso: finanzas.reembolso,
              items: montos.items.length,
            },
          },
          tx,
        );

        return {
          devolucionId: devolucion.devolucionId,
          notaCreditoId,
          total: montos.total,
          aplicadoCxc: finanzas.aplicadoCxc,
          saldoFavor: finanzas.saldoFavor,
          reembolso: finanzas.reembolso,
        } satisfies ResultadoDevolucion;
      },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error
          ? error.code
          : undefined;
        if (code === 'P2002') {
          // En Serializable, la instantánea del perdedor puede ser anterior al
          // commit del ganador. Consultar la clave fuera de la tx fallida.
          const replay = await buscarRepetida();
          if (replay) return replay;
          throw error;
        }
        if ((code !== '40P01' && !isTransactionWriteConflict(error)) || intento === 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, intento * 10));
      }
    }
    throw new Error('No se pudo registrar la devolución.');
  },
};
