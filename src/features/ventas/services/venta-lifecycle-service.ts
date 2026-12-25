import { captureConfirmedPveDelivery } from '@/features/reportes-financieros/lib/temporal-pve-delivery-capture';
import { lockSaleMutation } from '@/features/ventas/services/sale-mutation-lock';
import { costoMovimientoConsistente } from '@/features/inventario/costo-movimiento';
import { lockInventoryProducts } from '@/lib/services/inventory-product-lock';
import { parseBankSaleEffects } from '@/features/contabilidad/services/bank-sale-effects';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { Prisma } from '@/generated/prisma/client';
import { isTransactionWriteConflict } from '@/lib/db/transaction-write-conflict';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { getOrCreateTurnoActivo } from '@/features/turnos-pos';
import { lockShiftRow, requireOpenShift } from '@/features/turnos-pos/shift-lock';
import { hasFeature, requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento, revertirMovimientosDeOrigen, getMovimientosDeOrigen } from '@/features/inventario/movimientos';
import { allocateFifoForSale, getCostoFifoVentaValorado } from '@/lib/services/fifo-allocation';
import { resolverModoTenant } from '@/features/contabilidad-formal/lib/modo-tenant';
import { emitirCostoVenta } from '@/features/contabilidad-formal/services/sale-posting-service';
import { reverseFormalEntries } from '@/features/contabilidad-formal/services/reversal-service';
import { acumularPuntosPorCompraTx } from '@/features/ventas/services/lealtad-integration';
import { registrarCompraEnPerfil } from '@/features/crm/services/cdp-perfil-service';
import { retenerEventosCompra } from '@/features/automatizacion/services/outbox-compra';
import { applyFacturacionCobroWorkflow } from '@/features/ventas/services/facturacion-workflow';
import { exigirLimiteCredito, lockCreditoCliente } from '@/features/crm/services/credito-enforcement';
import { resolverSerieYNumero } from '@/features/ventas/services/serie-facturacion-service';
import { lockOferta } from '@/features/ofertas/lib/oferta-lock';
import { revertirCompraEnPerfil } from '@/features/crm/services/cdp-reversion-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { anularVentaSchema, facturarVentaSchema } from '@/features/ventas/schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { FacturarVentaInput } from '@/features/ventas/schemas';

/**
 * @description Acumulado de reconciliaciones para su reversión bancaria.
 * Duplicado intencional del helper del mutation-service para no acoplar
 * ambos módulos en este change (se consolida si PVE-T3 lo amerita).
 */
function hasClosedPeriodEffects(venta: {
  turno?: { estado: string; arqueos?: readonly unknown[] } | null;
}): boolean {
  return (
    (venta.turno != null && venta.turno.estado !== 'ABIERTO') ||
    (venta.turno?.arqueos?.length ?? 0) > 0
  );
}

/**
 * @description Lee los efectos persistidos del cobro. Conserva la reversión clásica
 * para cobros anteriores al registro de efectos.
 */
function getOriginalBankEffects(row: {
  cuentaId: string;
  moneda: string;
  monto: Prisma.Decimal;
  efectosBancarios?: Prisma.JsonValue | null;
}) {
  if (row.efectosBancarios == null) {
    return [{ cuentaId: row.cuentaId, moneda: row.moneda, delta: row.monto.toString() }];
  }
  const effects = parseBankSaleEffects(row.efectosBancarios, row.cuentaId);
  if (!effects) {
    throw new ActionError('Efectos bancarios de la venta no verificables', 'VALIDATION_ERROR');
  }
  return effects;
}

/** @description Invierte los efectos bancarios bajo el mismo tenant y transacción. */
async function reverseReconciliations(
  tx: Prisma.TransactionClient,
  evidence: readonly Prisma.EvidenciaReversoBancarioCreateManyInput[],
  tenantId: string,
) {
  const grouped = new Map<string, { cuentaId: string; total: number }>();
  for (const row of evidence) {
    const delta = Number(row.montoOriginalFirmado);
    if (!Number.isFinite(delta)) {
      throw new ActionError('Monto de reconciliación inválido', 'VALIDATION_ERROR');
    }
    const key = `${row.cuentaId}:${row.moneda}`;
    grouped.set(key, { cuentaId: row.cuentaId, total: (grouped.get(key)?.total ?? 0) + delta });
  }

  for (const { cuentaId, total } of grouped.values()) {
    if (total === 0) continue;
    const updated = await tx.cuentaBancaria.updateMany({
      where: { cuentaId, tenantId, ...(total > 0 ? { saldo: { gte: total } } : {}) },
      data: { saldo: total > 0 ? { decrement: total } : { increment: -total } },
    });
    if (updated.count !== 1) {
      throw new ActionError(
        `Saldo insuficiente para revertir la reconciliación en ${cuentaId}`,
        'SALDO_INSUFICIENTE',
      );
    }
  }
}

const ANULAR_SELECT = {
  ventaId: true,
  cantidad: true,
  clienteId: true,
  tenantId: true,
  estado: true,
  puntoDeVentaId: true,
  turnoId: true,
  ofertaId: true,
  deletedAt: true,
  factura: { select: { idFactura: true, tenantId: true } },
  reconciliaciones: {
    select: {
      reconciliacionId: true, cuentaId: true, moneda: true, monto: true, fechaReconciliacion: true,
      efectosBancarios: true,
    },
  },
  turno: {
    select: { estado: true, arqueos: { select: { id: true }, take: 1 } },
  },
  items: {
    select: {
      id: true,
      productoId: true,
      cantidad: true,
      producto: { select: { id: true, almacenId: true, tenantId: true, precioCosto: true } },
    },
  },
} as const;

/**
 * @description Servicio de ciclo de vida del pedido de venta (PVE).
 * Transiciones: PEDIDO → ENTREGADA → FACTURADA, y cualquier estado → ANULADA.
 * Todas las transiciones se reclaman dentro de una transacción con un guard
 * condicionado al estado origen para tolerancia a dobles envíos.
 */
export const VentaLifecycleService = {
  /**
   * @description Entrega un pedido (PEDIDO → ENTREGADA): descuenta el stock,
   * registra el kardex y aplica las allocations FIFO.
   * @param {object} params - ventaId del pedido y usuario autenticado.
   * @returns {Promise<{ventaId: string, estado: 'ENTREGADA'}>} Estado alcanzado.
   */
  async entregarVenta({ ventaId, user }: { ventaId: string; user: AuthenticatedUser }) {
    requireFeature(user, 'ventas-pedidos', 'gestionar pedidos de venta');
    requirePermission(user, 'ventas.pedido.gestionar', 'entregar pedidos de venta');
    const tenantId = requireTenant(user);

    const venta = await prisma.venta.findUnique({
      where: { ventaId },
      select: ANULAR_SELECT,
    });
    if (!venta || venta.tenantId !== tenantId) {
      throw new ActionError('Venta no encontrada', 'NOT_FOUND');
    }

    return prisma.$transaction(async (tx) => {
      const current = await tx.venta.findUnique({
        where: { ventaId },
        select: { estado: true, deletedAt: true },
      });
      if (!current || current.deletedAt || current.estado !== 'PEDIDO') {
        throw new ActionError(
          'El pedido ya fue procesado o no está en estado PEDIDO.',
          'ESTADO_INVALIDO',
        );
      }

      // Validación de disponibilidad en el momento de la entrega (sin reserva).
      // Se guarda el costo leído dentro de la tx para que el kardex no derive.
      await lockInventoryProducts(tx, tenantId, venta.items.map(item => item.productoId));
      const costosEnTx = new Map<string, number>();
      for (const item of venta.items) {
        const producto = await tx.producto.findUnique({
          where: { id: item.productoId },
          select: { id: true, nombre: true, tenantId: true, almacenId: true, precioCosto: true },
        });
        if (!producto || producto.tenantId !== tenantId) {
          throw new ActionError(
            `Producto con ID ${item.productoId} no encontrado`,
            'NOT_FOUND',
          );
        }
        costosEnTx.set(item.productoId, producto.precioCosto);
        const ubicacion = venta.puntoDeVentaId
          ? { tipoUbicacion: 'punto_venta' as const, ubicacionId: venta.puntoDeVentaId }
          : item.producto.almacenId
            ? { tipoUbicacion: 'almacen' as const, ubicacionId: item.producto.almacenId }
            : null;
        if (!ubicacion) continue;
        const stock = await tx.stockUbicacion.findUnique({
          where: {
            productoId_tipoUbicacion_ubicacionId: {
              productoId: item.productoId,
              tipoUbicacion: ubicacion.tipoUbicacion,
              ubicacionId: ubicacion.ubicacionId,
            },
          },
          select: { cantidadDisponible: true },
        });
        if (stock === null) {
          throw new ActionError(
            `El producto "${producto.nombre}" no tiene registro de stock en la ubicación de entrega.`,
            'STOCK_INCONSISTENTE',
          );
        }
        if (stock.cantidadDisponible < item.cantidad) {
          throw new ActionError(
            `Stock insuficiente para entregar. Disponible: ${stock.cantidadDisponible}, solicitado: ${item.cantidad}`,
            'STOCK_INSUFICIENTE',
          );
        }
      }

      // Fecha efectiva del devengo del costo de venta: la entrega es el hecho
      // que compensa el inventario. Se persiste en la misma transicion para
      // que el replay historico atribuya el costo al mismo periodo.
      const fechaCostoVenta = new Date();
      const claimed = await tx.venta.updateMany({
        where: { ventaId, tenantId, estado: 'PEDIDO', deletedAt: null },
        data: { estado: 'ENTREGADA', costoVentaFecha: fechaCostoVenta, cdpCompraProcesada: false },
      });
      if (claimed.count !== 1) {
        throw new ActionError(
          'El pedido ya fue procesado o no está en estado PEDIDO.',
          'ESTADO_INVALIDO',
        );
      }

      // Acreditar solo la entrega interna realmente confirmada; el pedido antiguo sin fuente queda N/D.
      await captureConfirmedPveDelivery(tx, { tenantId, orderId: ventaId, effectiveAt: fechaCostoVenta });

      for (const [itemIdx, item] of venta.items.entries()) {
        const costoUnitario = costosEnTx.get(item.productoId) ?? item.producto.precioCosto;
        const ubicacion = venta.puntoDeVentaId
          ? { tipoUbicacion: 'punto_venta' as const, ubicacionId: venta.puntoDeVentaId }
          : item.producto.almacenId
            ? { tipoUbicacion: 'almacen' as const, ubicacionId: item.producto.almacenId }
            : null;
        if (!ubicacion) continue;
        await upsertStockUbicacion(tx, {
          tenantId,
          productoId: item.productoId,
          tipoUbicacion: ubicacion.tipoUbicacion,
          ubicacionId: ubicacion.ubicacionId,
          modo: 'increment',
          delta: -item.cantidad,
        });
        await registrarMovimiento(tx, {
          tenantId,
          productoId: item.productoId,
          tipoOrigen: 'VENTA',
          origenId: venta.ventaId,
          tipoUbicacion: ubicacion.tipoUbicacion,
          ubicacionId: ubicacion.ubicacionId,
          cantidad: -item.cantidad,
          costoUnitario,
          secuencia: `ITEM-${itemIdx}`,
          creadoPorId: user.userId,
        });
      }

      await allocateFifoForSale(tx, tenantId, ventaId);

      // Capa de contabilidad formal: la entrega del pedido compensa el
      // inventario con el costo FIFO real de los lotes consumidos.
      if ((await resolverModoTenant(tx, tenantId)) !== 'off') {
        const costoFifo = await getCostoFifoVentaValorado(tx, tenantId, ventaId);
        // Una entrega sin costo no tiene nada que devengar: el motor formal
        // rechaza montos cero y la transacción revertiría. El costo nulo
        // (sin valorar) mantiene el comportamiento previo (falla al postear).
        if (costoFifo && costoFifo.cantidad > 0 && costoFifo.montoFuncional !== 0) {
          await emitirCostoVenta(
            tx,
            { tenantId, userId: user.userId },
            {
              ventaId,
              fecha: fechaCostoVenta,
              costoFifo: costoFifo.montoFuncional,
              monedaFuncional: costoFifo.monedaFuncional,
            },
          );
        }
      }

      // La entrega es la única transición de compra de un pedido; leer cliente bajo el lock del estado.
      const lealtad = hasFeature(user, 'lealtad-programa');
      const cdp = lealtad || hasFeature(user, 'crm-cdp');
      const automatizacion = process.env.CRM_LOYALTY_OUTBOX_ENABLED === 'true'
        && (hasFeature(user, 'automatizacion-triggers') || hasFeature(user, 'automatizacion-webhooks'));
      if (cdp || automatizacion) {
        const confirmada = await tx.venta.findUnique({ where: { ventaId, tenantId }, select: { clienteId: true } });
        if (!confirmada) throw new ActionError('Venta no encontrada', 'NOT_FOUND');
        if (confirmada.clienteId) {
          const compra = { tenantId, ventaId, clienteId: confirmada.clienteId };
          if (cdp) await registrarCompraEnPerfil(tx, compra);
          if (lealtad) await acumularPuntosPorCompraTx(tx, compra);
          if (automatizacion) await retenerEventosCompra(tx, compra, true);
        }
      }

      await AuditLogService.logStrict(
        {
          accion: 'EXECUTE',
          entidad: 'VENTA',
          entidadId: ventaId,
          usuarioId: user.userId,
          detalles: { tipo: 'PEDIDO_ENTREGADO', items: venta.items.length },
        },
        tx,
      );

      return { ventaId, estado: 'ENTREGADA' as const };
    });
  },

  /**
   * @description Factura una venta entregada (ENTREGADA → FACTURADA): crea la
   * Factura con serie del tenant y aplica el workflow de cobro (CxC/anticipos)
   * cuando hay vencimiento. Requiere las features de facturación del plan.
   * @param {object} params - ventaId, datos de cobro/facturación y usuario.
   * @returns {Promise<{ventaId: string, estado: 'FACTURADA', facturaId: string}>}
   */
  async facturarVenta({
    ventaId,
    input,
    user,
  }: {
    ventaId: string;
    input: FacturarVentaInput;
    user: AuthenticatedUser;
  }) {
    requireFeature(user, 'ventas-pedidos', 'facturar pedidos de venta');
    requireFeature(user, 'facturacion', 'facturar ventas');
    requireFeature(user, 'ventas-factura', 'generar factura desde ventas');
    requirePermission(user, 'ventas.pedido.gestionar', 'facturar pedidos de venta');
    const tenantId = requireTenant(user);
    const parsed = facturarVentaSchema.parse(input ?? {});
    const requestedMaturity = parsed.tipoVencimiento
      ?? (parsed.fechaVencimiento ? 'fecha' : null);
    if (requestedMaturity && requestedMaturity !== 'contra_pago') {
      requireFeature(user, 'cuentas-cobrar', 'crear facturas con saldo pendiente');
    }

    const venta = await prisma.venta.findUnique({
      where: { ventaId },
      select: {
        ventaId: true,
        tenantId: true,
        estado: true,
        deletedAt: true,
        clienteId: true,
        total: true,
        descuento: true,
        observaciones: true,
        puntoDeVentaId: true,
        turnoId: true,
        turno: { select: { estado: true } },
        factura: { select: { idFactura: true } },
      },
    });
    if (!venta || venta.tenantId !== tenantId) {
      throw new ActionError('Venta no encontrada', 'NOT_FOUND');
    }
    if (venta.deletedAt) {
      throw new ActionError('La venta está anulada.', 'ESTADO_INVALIDO');
    }
    if (!venta.clienteId) {
      throw new ActionError(
        'La venta no tiene cliente asociado; no se puede facturar.',
        'CLIENTE_REQUERIDO',
      );
    }
    if (venta.factura?.idFactura) {
      throw new ActionError('La venta ya tiene una factura asociada.', 'ESTADO_INVALIDO');
    }
    const totalVenta = venta.total;
    if (totalVenta == null || !Number.isSafeInteger(totalVenta) || totalVenta < 0) {
      throw new ActionError('Importe de la entrega no verificable.', 'VALIDATION_ERROR');
    }
    const vencimiento = requestedMaturity ?? 'contra_pago';
    const pendiente = totalVenta > 0 && vencimiento !== 'contra_pago';
    const montos = {
      EFECTIVO: parsed.montoEfectivo ?? 0,
      TARJETA: parsed.montoTarjeta ?? 0,
      TRANSFERENCIA: parsed.montoTransferencia ?? 0,
      CREDITO: parsed.montoCredito ?? 0,
    };
    const suma = Object.values(montos).reduce((total, monto) => total + monto, 0);
    const metodo = parsed.metodoPago ?? (pendiente ? 'CREDITO' : null);
    const sinDesglose = [parsed.montoEfectivo, parsed.montoTarjeta, parsed.montoTransferencia, parsed.montoCredito]
      .every(monto => monto == null);
    const creditoImplicito = pendiente && metodo === 'CREDITO' && sinDesglose;
    const coincide = creditoImplicito || (suma === totalVenta &&
      (metodo === 'MIXTO' || (metodo == null ? totalVenta === 0 : montos[metodo] === suma)));
    const usaCaja = montos.EFECTIVO > 0;
    const usaBanco = montos.TARJETA > 0 || montos.TRANSFERENCIA > 0;
    if (!coincide || (pendiente && metodo !== 'CREDITO') ||
      (totalVenta > 0 && !pendiente && (metodo === 'CREDITO' || montos.CREDITO > 0))) {
      throw new ActionError('El método o los importes del cobro no coinciden con el total y vencimiento.', 'VALIDATION_ERROR');
    }
    // Como POS, una sola conciliación admite caja o banco, no ambos.
    if (!pendiente && usaCaja && usaBanco) {
      throw new ActionError('La factura no admite combinar caja y banco en una sola conciliación.', 'COBRO_MIXTO_NO_CONFIGURADO');
    }
    const clienteId = venta.clienteId;

    // El cobro se amarra al turno vigente AHORA (no al turno del pedido, que puede
    // estar cerrado). Se resuelve antes de la transacción y se revalida bajo el
    // lock de turno. Si el módulo exige turno, un error de apertura bloquea el cobro;
    // solo un tenant sin gestión de turnos puede facturar sin asociar turno.
    let turnoCobroId: string | null =
      venta.turnoId && venta.turno?.estado === 'ABIERTO' ? venta.turnoId : null;
    if (!turnoCobroId && hasFeature(user, 'turnos-pos')) {
      const turnoActual = await getOrCreateTurnoActivo({
        puntoDeVentaId: venta.puntoDeVentaId,
      });
      if (!turnoActual.success) throw new ActionError(turnoActual.error?.message ?? 'Debe abrir un turno antes de cobrar', 'NO_TURNO_ACTIVO');
      turnoCobroId = turnoActual.data.turnoId;
    }

    return prisma.$transaction(async (tx) => {
      await lockSaleMutation(tx, tenantId, ventaId);
      if (turnoCobroId) await requireOpenShift(tx, tenantId, turnoCobroId, venta.puntoDeVentaId);
      const current = await tx.venta.findUnique({
        where: { ventaId },
        select: { estado: true, deletedAt: true,
          reconciliaciones: { where: { tenantId }, select: { reconciliacionId: true }, take: 1 } },
      });
      if (!current || current.deletedAt || current.estado !== 'ENTREGADA') {
        throw new ActionError(
          'Solo se puede facturar una venta en estado ENTREGADA.',
          'ESTADO_INVALIDO',
        );
      }

      // Facturar no puede convertir un anticipo/conciliación anterior en otro cobro.
      // Las entregas ya conciliadas requieren un flujo de imputación explícito.
      if (current.reconciliaciones?.length) {
        throw new ActionError('La entrega ya tiene cobros; requiere conciliación antes de facturar.', 'CONFLICT');
      }
      const montoCreditoSolicitado = pendiente ? totalVenta : 0;
      if (montoCreditoSolicitado > 0) {
        // Lock de crédito del cliente: la evaluación se serializa contra otras
        // ventas/ediciones de deuda concurrentes del mismo cliente.
        await lockCreditoCliente(tx, tenantId, clienteId);
        const res = await exigirLimiteCredito({
          client: tx,
          tenantId,
          clienteId,
          montoRequerido: montoCreditoSolicitado,
          user,
        });
        if (res.overrideUsado) {
          await AuditLogService.logStrict(
            {
              accion: 'EXECUTE',
              entidad: 'VENTA',
              entidadId: ventaId,
              usuarioId: user.userId,
              detalles: {
                tipo: 'CREDITO_OVERRIDE',
                clienteId,
                limiteCredito: res.limiteCredito,
                saldoVivo: res.saldoVivo,
                montoRequerido: res.montoEvaluado,
              },
            },
            tx,
          );
        }
      }

      // C-6/D7: numeración compartida con la facturación de servicios.
      const { serieId, numeroConsecutivo, numeroFactura } = await resolverSerieYNumero(tx, tenantId);

        const claimed = await tx.venta.updateMany({
          where: { ventaId, tenantId, estado: 'ENTREGADA', deletedAt: null },
          data: {
            estado: 'FACTURADA',
            turnoId: turnoCobroId ?? null,
            metodoPago: metodo,
            montoEfectivo: montos.EFECTIVO,
            montoTarjeta: montos.TARJETA,
            montoTransferencia: montos.TRANSFERENCIA,
            montoCredito: pendiente ? totalVenta : montos.CREDITO,
          },
        });
      if (claimed.count !== 1) {
        throw new ActionError(
          'Solo se puede facturar una venta en estado ENTREGADA.',
          'ESTADO_INVALIDO',
        );
      }

      // El cargo por transporte no se persiste en Venta (MEDIA-2): si el pedido
      // lo requiriese, se agregará como columna de Venta en un change separado.
      const descuento = venta.descuento ?? 0;
      const factura = await tx.factura.create({
        data: {
          tenantId,
          serieId,
          numeroConsecutivo,
          numeroFactura,
          tipoDocumento: 'FACTURA',
          ventaId,
          clienteId,
          subtotal: totalVenta + descuento,
          descuento,
          total: Math.max(totalVenta, 0),
          estado: totalVenta === 0 ? 'PAGADA' : 'PENDIENTE',
          creadoPor: user.userId || 'sistema',
          fechaVencimiento: pendiente && parsed.fechaVencimiento ? new Date(parsed.fechaVencimiento) : null,
          cuentaBancariaId: null,
        },
      });

      if (totalVenta > 0) {
        await applyFacturacionCobroWorkflow(tx, {
          ventaId,
          facturaId: factura.idFactura,
          clienteId,
          montoTotal: Math.max(totalVenta, 0),
          usuarioId: user.userId || 'sistema',
          tenantId,
          observaciones: venta.observaciones,
          tipoVencimiento: vencimiento,
          claseTesoreria: pendiente ? undefined : usaCaja ? 'caja' : 'banco',
          fechaVencimiento: parsed.fechaVencimiento || undefined,
          cuentaBancariaId: parsed.cuentaBancariaId || undefined,
          fechaEmision: factura.fechaEmision,
        });
      }

      await AuditLogService.logStrict(
        {
          accion: 'EXECUTE',
          entidad: 'VENTA',
          entidadId: ventaId,
          usuarioId: user.userId,
          detalles: { tipo: 'PEDIDO_FACTURADO', facturaId: factura.idFactura, numeroFactura },
        },
        tx,
      );

      // Facturar una entrega no vuelve a otorgar puntos ni activa compras históricas.
      return { ventaId, estado: 'FACTURADA' as const, facturaId: factura.idFactura };
    });
  },

  /**
   * @description Anula una venta según su estado del ciclo de vida.
   * - PEDIDO: solo marca (nunca tuvo efectos de stock ni documentos).
   * - ENTREGADA/FACTURADA: reversión completa vigente (stock, kardex, FIFO,
   *   reconciliaciones, CxC y factura).
   * Siempre escribe estado=ANULADA y deletedAt en la misma transacción.
   * @param {object} params - ventaId, motivo opcional y usuario autenticado.
   * @returns {Promise<{ventaId: string, anulada: boolean}>} Resultado.
   */
  async anularVentaPorEstado({
    ventaId,
    motivo,
    user,
  }: {
    ventaId: string;
    motivo?: string | null;
    user: AuthenticatedUser;
  }) {
    requireFeature(user, 'ventas-pos', 'anular ventas');
    requirePermission(user, 'ventas.venta.anular', 'anular ventas');
    const parsed = anularVentaSchema.parse({ ventaId, motivo });
    const tenantId = requireTenant(user);

    const venta = await prisma.venta.findUnique({
      where: { ventaId: parsed.ventaId },
      select: ANULAR_SELECT,
    });

    if (!venta || venta.tenantId !== tenantId) {
      throw new ActionError('Venta no encontrada', 'NOT_FOUND');
    }
    if (venta.deletedAt) {
      throw new ActionError('La venta ya está anulada', 'VALIDATION_ERROR');
    }
    // La guarda de turno cerrado solo aplica cuando hubo efectos que revertir:
    // un PEDIDO nunca movió dinero ni stock, así que puede anularse después.
    if (venta.estado !== 'PEDIDO' && hasClosedPeriodEffects(venta)) {
      throw new ActionError(
        'No se puede anular una venta de un turno cerrado o con arqueo.',
        'FINANCIAL_REVERSAL_REQUIRED',
      );
    }

    await prisma.$transaction(async (tx) => {
      await lockSaleMutation(tx, tenantId, parsed.ventaId);
      // Same order as cash count, invoice and refund: shift before sale/inventory.
      if (venta.turnoId) await lockShiftRow(tx, tenantId, venta.turnoId);
      // Offer writers take offer before accounting; reconciliation takes accounting
      // before sale. Acquire both in that order, before the sale row.
      if (venta.ofertaId) await lockOferta(tx, tenantId, venta.ofertaId);
      await acquireAccountingTenantLock(tx, tenantId);
      await tx.$queryRaw`
        SELECT "ventaId" FROM "Venta"
        WHERE "ventaId" = ${parsed.ventaId} AND "tenantId" = ${tenantId}
        FOR UPDATE
      `;
      const currentVenta = await tx.venta.findUnique({
        where: { ventaId: parsed.ventaId },
        select: ANULAR_SELECT,
      });

      if (!currentVenta || currentVenta.tenantId !== tenantId) {
        throw new ActionError('Venta no encontrada', 'NOT_FOUND');
      }
      if (currentVenta.ofertaId !== venta.ofertaId) {
        throw new ActionError('La oferta vinculada cambió. Reintente la anulación.', 'CONFLICT');
      }
      if (currentVenta.turnoId !== venta.turnoId) {
        throw new ActionError('El turno de la venta cambió. Reintente la anulación.', 'CONFLICT');
      }
      if (currentVenta.factura?.tenantId && currentVenta.factura.tenantId !== tenantId) {
        throw new ActionError('Venta no encontrada', 'NOT_FOUND');
      }
      if (currentVenta.deletedAt) {
        throw new ActionError('La venta ya está anulada', 'VALIDATION_ERROR');
      }
      if (currentVenta.estado !== 'PEDIDO' && hasClosedPeriodEffects(currentVenta)) {
        throw new ActionError(
          'No se puede anular una venta de un turno cerrado o con arqueo.',
          'FINANCIAL_REVERSAL_REQUIRED',
        );
      }

      // Reclamo atómico de la anulación: si otra operación la ganó, count != 1
      // y ningún efecto colateral se aplica dos veces.
      if (currentVenta.estado !== 'PEDIDO') {
        // DNC: una venta con devoluciones registradas no se anula (la reversión
        // total reintegraría dos veces las unidades ya devueltas); la devolución
        // al 100% cubre ese caso.
        const devolucionesActivas = await tx.devolucionVenta.count({
          where: {
            tenantId,
            ventaId: parsed.ventaId,
            estado: 'REGISTRADA',
          },
        });
        if (devolucionesActivas > 0) {
          throw new ActionError(
            'La venta tiene devoluciones registradas. Para revertirla por completo, complete la devolución del 100% en lugar de anularla.',
            'VENTA_CON_DEVOLUCIONES',
          );
        }
      }

      const fechaAnulacion = new Date();
      const marked = await tx.venta.updateMany({
        where: {
          ventaId: parsed.ventaId,
          tenantId,
          deletedAt: null,
        },
        data: {
          estado: 'ANULADA',
          deletedAt: fechaAnulacion,
          // Limbo de ofertas: liberar el vínculo (unique) para que la oferta
          // pueda reconvertirse/facturarse; los NULL no colisionan con el unique.
          ofertaId: null,
          observaciones: parsed.motivo ? `ANULADA: ${parsed.motivo}` : 'ANULADA',
        },
      });

      if (marked.count !== 1) {
        throw new ActionError('La venta ya está anulada', 'VALIDATION_ERROR');
      }

      // Limbo de ofertas: una oferta cuya venta se anuló vuelve a ACEPTADA
      // para permitir reintento de conversión o facturación directa.
      if (currentVenta.ofertaId) {
        // El lock se tomó antes del contable y de la venta.
        const ofertaActual = await tx.oferta.findFirst({
          where: { id: currentVenta.ofertaId, tenantId },
          select: {
            estado: true,
            venta: { select: { ventaId: true, deletedAt: true } },
          },
        });
        // Si otra venta viva ya tomó el vínculo (p. ej. una facturación
        // concurrente que se confirmó antes), la oferta ya tiene su documento:
        // no se reabre, o quedaría facturable por segunda vez.
        const otraVentaViva = ofertaActual?.venta && !ofertaActual.venta.deletedAt;
        if (!otraVentaViva) {
          await tx.oferta.updateMany({
            where: {
              id: currentVenta.ofertaId,
              tenantId,
              estado: { in: ['ACEPTADA', 'FACTURADA'] },
            },
            data: { estado: 'ACEPTADA' },
          });
        }
      }

      if (currentVenta.estado === 'PEDIDO') {
        // Un pedido nunca descontó stock ni generó documentos: solo se marca.
        await AuditLogService.logStrict(
          {
            accion: 'EXECUTE',
            entidad: 'VENTA',
            entidadId: parsed.ventaId,
            usuarioId: user.userId,
            detalles: { motivo: parsed.motivo ?? null, tipo: 'PEDIDO_ANULADO' },
          },
          tx,
        );
        return;
      }

      // ENTREGADA / FACTURADA: reversión completa (lógica histórica de anulación).
      let cuentasPorCobrarAnuladas = 0;
      if (currentVenta.factura?.idFactura) {
        await tx.factura.update({
          where: { idFactura: currentVenta.factura.idFactura },
          data: { estado: 'ANULADA' },
        });
      }

      const cuentasPorCobrar = await tx.cuentaPorCobrar.findMany({
        where: {
          tenantId,
          OR: [
            { facturaId: parsed.ventaId },
            ...(currentVenta.factura?.idFactura
              ? [{ facturaId: currentVenta.factura.idFactura }]
              : []),
          ],
        },
        select: { id: true },
      });

      if (cuentasPorCobrar.length > 0) {
        cuentasPorCobrarAnuladas = cuentasPorCobrar.length;
        await tx.cuentaPorCobrar.updateMany({
          where: {
            tenantId,
            id: { in: cuentasPorCobrar.map((cuenta) => cuenta.id) },
          },
          data: { estado: 'ANULADA' },
        });
      }

      const reconciliaciones = currentVenta.reconciliaciones ?? [];

      // Capa de contabilidad formal: los asientos de la venta se anulan con su
      // contraasiento (ingreso reconocido, costo devengado y cobro al contado)
      // antes de retirar los documentos que los originaron, aun con la emisión
      // formal apagada si existe el asiento original.
      await reverseFormalEntries(tx, { tenantId, userId: user.userId }, [
        ...(currentVenta.factura?.idFactura
          ? [{ tipo: 'factura', id: currentVenta.factura.idFactura }]
          : []),
        { tipo: 'venta_costo', id: parsed.ventaId },
        ...reconciliaciones.map((reconciliacion) => ({
          tipo: 'reconciliacion_venta',
          id: reconciliacion.reconciliacionId,
        })),
      ]);

      const evidencia = reconciliaciones.flatMap((row) => {
        if (row.efectosBancarios == null && (!Number.isFinite(Number(row.monto)) || Number(row.monto) < 0)) {
          throw new ActionError('Monto de reconciliación inválido', 'VALIDATION_ERROR');
        }
        return getOriginalBankEffects(row)
          .filter((effect) => Number(effect.delta) !== 0)
          .map((effect) => ({
            tenantId,
            origenTipo: 'reconciliacion-venta',
            origenId: row.reconciliacionId,
            cuentaId: effect.cuentaId,
            moneda: effect.moneda,
            montoOriginalFirmado: effect.delta,
            fechaOriginal: row.fechaReconciliacion,
            fechaReverso: fechaAnulacion,
          }));
      });
      await reverseReconciliations(tx, evidencia, tenantId);

      if (reconciliaciones.length > 0) {
        if (evidencia.length) await tx.evidenciaReversoBancario.createMany({ data: evidencia });
        await tx.reconciliacionVenta.deleteMany({
          where: { tenantId, ventaId: parsed.ventaId },
        });
      }

      const esperadas = new Map<string, number>();
      for (const item of currentVenta.items) {
        if (item.producto.tenantId !== tenantId) throw new ActionError('Producto de venta no verificable', 'KARDEX_NO_CERTIFICADO');
        esperadas.set(item.productoId, (esperadas.get(item.productoId) ?? 0) + item.cantidad);
      }
      await lockInventoryProducts(tx, tenantId, [...esperadas.keys()]);
      const filtros = { tenantId, tipoOrigen: 'VENTA' as const, origenId: venta.ventaId };
      const movimientos = await getMovimientosDeOrigen(tx, filtros);
      const observadas = new Map<string, number>();
      for (const m of movimientos) {
        if (!esperadas.has(m.productoId) || m.secuencia.startsWith('REV-') || m.cantidad >= 0 ||
          m.costoUnitario < 0 || !costoMovimientoConsistente(m.cantidad, m.costoUnitario, m.costoTotal) ||
          (m.tipoUbicacion !== 'punto_venta' && (m.tipoUbicacion !== 'almacen' || !m.ubicacionHijaId)))
          throw new ActionError('Kardex original de venta no verificable', 'KARDEX_NO_CERTIFICADO');
        observadas.set(m.productoId, (observadas.get(m.productoId) ?? 0) - m.cantidad);
      }
      if ([...esperadas].some(([id, cantidad]) => observadas.get(id) !== cantidad) ||
        (currentVenta.cantidad > 0 && esperadas.size === 0))
        throw new ActionError('La venta carece de Kardex completo; requiere revisión histórica', 'KARDEX_NO_CERTIFICADO');
      for (const m of movimientos) {
        if (m.tipoUbicacion === 'punto_venta' && !await tx.puntoDeVenta.findFirst({ where: { tenantId, pvId: m.ubicacionId }, select: { pvId: true } }))
          throw new ActionError('Ubicación histórica no verificable', 'KARDEX_NO_CERTIFICADO');
        await upsertStockUbicacion(tx, { tenantId, productoId: m.productoId, tipoUbicacion: m.tipoUbicacion as 'almacen' | 'punto_venta',
          ubicacionId: m.ubicacionId, ubicacionHijaId: m.ubicacionHijaId, modo: 'increment', delta: -m.cantidad });
      }
      await revertirMovimientosDeOrigen(tx, { ...filtros, creadoPorId: user.userId });

      await tx.purchaseAllocation.deleteMany({
        where: {
          tenantId,
          ventaItemId: { in: currentVenta.items.map((item) => item.id) },
        },
      });

      if (currentVenta.clienteId) {
        await revertirPuntosDeCompra(tx, { tenantId, ventaId: parsed.ventaId, origen: 'ANULACION' },
          hasFeature(user, 'automatizacion-triggers') || hasFeature(user, 'automatizacion-webhooks'));
        await revertirCompraEnPerfil(tx, { tenantId, ventaId: parsed.ventaId, origen: 'ANULACION' });
      }

      await AuditLogService.logStrict(
        {
          accion: 'EXECUTE',
          entidad: 'VENTA',
          entidadId: parsed.ventaId,
          usuarioId: user.userId,
          detalles: {
            motivo: parsed.motivo ?? null,
            facturaAnulada: Boolean(currentVenta.factura?.idFactura),
            cuentasPorCobrarAnuladas,
            reconciliacionesRevertidas: reconciliaciones.length,
            stockItemsRestored: currentVenta.items.length,
          },
        },
        tx,
      );
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    }).catch(error => {
      if (isTransactionWriteConflict(error)) throw new ActionError('La venta o su arqueo cambiaron. Reintente la anulación.', 'CONFLICT');
      throw error;
    });

    return { ventaId: parsed.ventaId, anulada: true };
  },
};
