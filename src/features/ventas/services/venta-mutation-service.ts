import { lockInventoryProducts } from '@/lib/services/inventory-product-lock';
import { Prisma, type Cupon } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { hasFeature, hasPermission, requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { validarCupon, type CuponInfo } from '@/features/cupones/services/cupon-validator';
import { registrarUsoCupon } from '@/features/cupones/services/cupon-reserva';
import type { BeneficioCashback } from '@/features/cupones/services/cashback-calculo';
import { coincideCashback } from '@/features/cupones/services/cashback-reserva';
import { cargarCashbackPos, snapshotCashbackPos } from './cashback-pos-contexto';
import { otorgarCashbackPorUso } from '@/features/lealtad/services/cashback-ledger-service';
import { acumularPuntosPorCompraTx } from '@/features/ventas/services/lealtad-integration';
import { registrarCompraEnPerfil } from '@/features/crm/services/cdp-perfil-service';
import { retenerEventosCompra } from '@/features/automatizacion/services/outbox-compra';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import { allocateFifoForSale, getCostoFifoVentaValorado } from '@/lib/services/fifo-allocation';
import { resolverModoTenant } from '@/features/contabilidad-formal/lib/modo-tenant';
import { emitirCostoVenta } from '@/features/contabilidad-formal/services/sale-posting-service';
import { createVentaSchema } from '@/features/ventas/schemas';
import { resolverSerieYNumero } from '@/features/ventas/services/serie-facturacion-service';
import { ventaMovilRecibo } from '@/features/ventas/services/venta-movil-recibo';
import { applyFacturacionCobroWorkflow } from '@/features/ventas/services/facturacion-workflow';
import { resolvePrecioVenta, type PrecioVentaFuente } from '@/features/ventas/services/precio-venta-resolver';
import { calculateUnitQuantityCost } from '@/lib/unit-quantity-cost';
import { calculateSaleUnitQuantity } from '@/lib/sale-unit-quantity';
import { isCompatibleUnitConversion } from '@/lib/inventory-unit-conversion-compatibility';
import { getOrCreateTurnoActivo } from '@/features/turnos-pos';
import { requireOpenShift } from '@/features/turnos-pos/shift-lock';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { VENTA_SELECT } from '@/features/ventas/services/venta-read-service';
import { VentaLifecycleService } from '@/features/ventas/services/venta-lifecycle-service';
import { validarCobro } from '@/features/ventas/services/pos-vuelto-calcu';
import {
	saldoVivoCliente,
	superaLimiteCredito,
} from '@/features/crm/services/credito-calculo';
import { exigirLimiteCredito, lockCreditoCliente } from '@/features/crm/services/credito-enforcement';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { AnularVentaInput, CreateVentaInput } from '@/features/ventas/schemas';

/** Detalle de un precio aplicado distinto al resuelto (permiso ventas.precio.override). */
type PriceOverrideDetalle = {
  productoId: string;
  nombre: string;
  precioEsperado: number;
  precioAplicado: number;
  fuente: PrecioVentaFuente;
};

/**
 * @description Descuenta el stock por item, registra el kardex de salida y
 * aplica las allocations FIFO (efectos de la entrega de una venta).
 * @param {Prisma.TransactionClient} tx - Cliente transaccional de Prisma.
 * @param {object} params - Datos de la entrega: tenant, venta, punto de venta
 * (o almacén por item), líneas y usuario que ejecuta.
 * @returns {Promise<void>} No devuelve valor; aborta la transacción si el
 * stock es insuficiente o el registro está inconsistente.
 */
async function aplicarEfectosInventario(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    ventaId: string;
    puntoDeVentaId?: string | null;
    itemsData: { productoId: string; cantidad: number; precioUnitario: number; total: number }[];
    userId: string;
  },
) {
  const { tenantId, ventaId, puntoDeVentaId, itemsData, userId } = params;
  await lockInventoryProducts(tx, tenantId, itemsData.map(item => item.productoId));
  for (const [itemIdx, item] of itemsData.entries()) {
    const producto = await tx.producto.findUnique({
      where: { id: item.productoId },
      select: {
        id: true,
        nombre: true,
        stock: true,
        precioCosto: true,
        almacenId: true,
        tenantId: true,
      },
    });

    if (!producto) {
      throw new ActionError(`Producto con ID ${item.productoId} no encontrado`, 'NOT_FOUND');
    }

    if (puntoDeVentaId) {
      const stockPV = await tx.stockUbicacion.findUnique({
        where: {
          productoId_tipoUbicacion_ubicacionId: {
            productoId: item.productoId,
            tipoUbicacion: 'punto_venta',
            ubicacionId: puntoDeVentaId,
          },
        },
        select: { cantidadDisponible: true },
      });

      if (stockPV === null) {
        throw new ActionError(
          `El producto "${producto.nombre}" no tiene registro de stock en este punto de venta. Complete el backfill de StockUbicacion antes de vender.`,
          'STOCK_INCONSISTENTE',
        );
      }

      if (stockPV.cantidadDisponible < item.cantidad) {
        throw new ActionError(
          `Stock insuficiente en el punto de venta. Disponible: ${stockPV.cantidadDisponible}, solicitado: ${item.cantidad}`,
          'STOCK_INSUFICIENTE',
        );
      }
    } else if (producto.almacenId) {
      const stockAlmacen = await tx.stockUbicacion.findUnique({
        where: {
          productoId_tipoUbicacion_ubicacionId: {
            productoId: item.productoId,
            tipoUbicacion: 'almacen',
            ubicacionId: producto.almacenId,
          },
        },
        select: { cantidadDisponible: true },
      });

      if (stockAlmacen === null) {
        throw new ActionError(
          `El producto "${producto.nombre}" no tiene registro de stock en su almacén. Complete el backfill de StockUbicacion antes de vender.`,
          'STOCK_INCONSISTENTE',
        );
      }

      if (stockAlmacen.cantidadDisponible < item.cantidad) {
        throw new ActionError(
          `Stock insuficiente en el almacén. Disponible: ${stockAlmacen.cantidadDisponible}, solicitado: ${item.cantidad}`,
          'STOCK_INSUFICIENTE',
        );
      }
    }

    if (puntoDeVentaId) {
      await upsertStockUbicacion(tx, {
        tenantId: producto.tenantId,
        productoId: item.productoId,
        tipoUbicacion: 'punto_venta',
        ubicacionId: puntoDeVentaId,
        modo: 'increment',
        delta: -item.cantidad,
      });
      await registrarMovimiento(tx, {
        tenantId,
        productoId: item.productoId,
        tipoOrigen: 'VENTA',
        origenId: ventaId,
        tipoUbicacion: 'punto_venta',
        ubicacionId: puntoDeVentaId,
        cantidad: -item.cantidad,
        costoUnitario: producto.precioCosto,
        secuencia: `ITEM-${itemIdx}`,
        creadoPorId: userId,
      });
    } else if (producto.almacenId) {
      await upsertStockUbicacion(tx, {
        productoId: item.productoId,
        tipoUbicacion: 'almacen',
        ubicacionId: producto.almacenId,
        modo: 'increment',
        delta: -item.cantidad,
      });
      await registrarMovimiento(tx, {
        tenantId,
        productoId: item.productoId,
        tipoOrigen: 'VENTA',
        origenId: ventaId,
        tipoUbicacion: 'almacen',
        ubicacionId: producto.almacenId,
        cantidad: -item.cantidad,
        costoUnitario: producto.precioCosto,
        secuencia: `ITEM-${itemIdx}`,
        creadoPorId: userId,
      });
    }
  }

  await allocateFifoForSale(tx, tenantId, ventaId);
}

type VentaRequest = { input: CreateVentaInput; user: AuthenticatedUser };

// Resolución exclusivamente de lectura, compartida por cotización y confirmación.
async function prepararVenta({ input, user }: VentaRequest, permitirOverride = true) {
    requireFeature(user, 'ventas-pos', 'realizar ventas');
    requirePermission(user, 'ventas.venta.registrar', 'registrar ventas');
    const parsed = createVentaSchema.parse(input);
    const tenantId = requireTenant(user);
    const hasFacturacion = user.planFeatures?.facturacion === true;

    if (parsed.clienteId && !hasFacturacion) {
      throw new ActionError(
        'Tu plan no incluye facturación. Para vincular clientes a ventas, actualiza tu plan.',
        'FEATURE_NOT_AVAILABLE',
      );
    }

    // ventas-factura: gate específico para ventas que generan factura
    if (parsed.clienteId) {
      requireFeature(user, 'ventas-factura', 'generar factura desde ventas');
    }

    // ── Resolución server-side de precios (LP-0 + LP-1.2): el precioUnitario
    // del payload nunca se persiste tal cual; se valida contra la cadena
    // cliente > PV > default del tenant > base antes de abrir la transacción.
    const puntoVenta = await prisma.puntoDeVenta.findFirst({
      where: { pvId: parsed.puntoDeVentaId, tenantId },
      select: { pvId: true, listaPrecioId: true, cuponPolitica: true },
    });
    if (!puntoVenta) {
      throw new ActionError('Punto de venta no encontrado', 'NOT_FOUND');
    }

    // Lista marcada como default del tenant: fallback intermedio (H3/LP-1.2).
    const listaDefault = await prisma.listaPrecio.findFirst({
      where: { tenantId, esDefault: true },
      select: { id: true },
    });
    const defaultListaId = listaDefault?.id ?? null;

    let clienteListaId: string | null = null;
    let clienteLimiteCredito: number | null = null;
    let segmentoCliente: string | null = null;
    if (parsed.clienteId) {
      const cliente = await prisma.cliente.findFirst({
        where: { clienteId: parsed.clienteId, tenantId },
        select: { listaPrecioId: true, limiteCredito: true, segmento: true },
      });
      if (!cliente) {
        throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
      }
      clienteListaId = cliente.listaPrecioId;
      clienteLimiteCredito = cliente.limiteCredito;
      segmentoCliente = cliente.segmento;
    }
    const productoIds = [...new Set(parsed.items.map((item) => item.productoId))];
    const productosParaPrecio = await prisma.producto.findMany({
      where: { id: { in: productoIds }, tenantId },
      select: {
        id: true,
        nombre: true,
        precioVenta: true,
        categoriaId: true,
        unidadId: true,
        unidad: {
          select: { unidadId: true, tenantId: true, nombre: true, simbolo: true, dimension: true },
        },
        unidadesConversion: {
          where: { tenantId },
          include: {
            unidad: {
              select: { unidadId: true, tenantId: true, nombre: true, simbolo: true, dimension: true },
            },
          },
        },
        precios: { select: { listaPrecioId: true, precio: true } },
      },
    });
    const productoPrecioMap = new Map(productosParaPrecio.map((p) => [p.id, p]));
    const productosNoEncontrados = productoIds.filter((productoId) => !productoPrecioMap.has(productoId));
    if (productosNoEncontrados.length > 0) {
      const plantillaNoVendible = await prisma.productoPlantilla.findFirst({
        where: { tenantId, id: { in: productosNoEncontrados } },
        select: { id: true },
      });
      if (plantillaNoVendible) {
        throw new ActionError(
          'Las plantillas no se pueden vender. Selecciona una variante del producto.',
          'PLANTILLA_NO_VENDIBLE',
        );
      }
    }

    const usaUnidadAlternativa = parsed.items.some((item) => {
      const producto = productoPrecioMap.get(item.productoId);
      return Boolean(item.unidadId && item.unidadId !== producto?.unidadId);
    });
    if (usaUnidadAlternativa) {
      requireFeature(user, 'unidades', 'conversiones de unidades');
    }

    const puedeOverridePrecio = permitirOverride && hasPermission(user, 'ventas.precio.override');
    const overrides: PriceOverrideDetalle[] = [];

    const itemsData = parsed.items.map((item) => {
      const producto = productoPrecioMap.get(item.productoId);
      if (!producto) {
        throw new ActionError(
          `Producto con ID ${item.productoId} no encontrado`,
          'NOT_FOUND',
        );
      }
      const { precio, fuente } = resolvePrecioVenta({
        precioBase: producto.precioVenta,
        precios: producto.precios,
        pvListaId: puntoVenta.listaPrecioId,
        clienteListaId,
        defaultListaId,
      });
      if (!item.unidadId) {
        if (precio !== item.precioUnitario) {
          if (!puedeOverridePrecio) {
            throw new ActionError(
              `El precio de "${producto.nombre}" no coincide con el vigente (${precio}). Recarga los productos e inténtalo de nuevo.`,
              'PRICE_MISMATCH',
            );
          }
          overrides.push({
            productoId: producto.id,
            nombre: producto.nombre,
            precioEsperado: precio,
            precioAplicado: item.precioUnitario,
            fuente,
          });
        }
        return {
          productoId: item.productoId,
          cantidad: item.cantidad,
          precioUnitario: item.precioUnitario,
          total: item.cantidad * item.precioUnitario,
        };
      }

      const unidadBase = producto.unidad;
      if (!producto.unidadId || !unidadBase || unidadBase.tenantId !== tenantId) {
        throw new ActionError('El producto no tiene una unidad base válida', 'VALIDATION_ERROR');
      }
      const conversion = item.unidadId === producto.unidadId
        ? null
        : producto.unidadesConversion.find((entry) =>
            entry.unidadId === item.unidadId && entry.baseUnidadId === producto.unidadId,
          );
      const unidadOrigen = item.unidadId === producto.unidadId ? unidadBase : conversion?.unidad;
      if (!unidadOrigen || unidadOrigen.tenantId !== tenantId || (item.unidadId !== producto.unidadId && !conversion)) {
        throw new ActionError('No existe una conversión válida para la unidad seleccionada', 'VALIDATION_ERROR');
      }
      const factorAStock = conversion?.factorAStock.toFixed() ?? '1';
      const conversionCompatible = isCompatibleUnitConversion({
        tenantId,
        productId: producto.id,
        stockUnitId: producto.unidadId,
        stockUnitDimension: unidadBase.dimension,
        sourceTenantId: unidadOrigen.tenantId,
        sourceUnitId: item.unidadId,
        sourceUnitDimension: unidadOrigen.dimension,
        conversionTenantId: conversion?.tenantId ?? tenantId,
        conversionProductId: conversion?.productoId ?? producto.id,
        conversionStockUnitId: conversion?.baseUnidadId ?? producto.unidadId,
        factorToStock: factorAStock,
      });
      if (!conversionCompatible) {
        throw new ActionError('La conversión de la unidad no es válida para este producto', 'VALIDATION_ERROR');
      }

      const conversionResult = puedeOverridePrecio
        ? calculateUnitQuantityCost({
            sourceQuantity: item.cantidad,
            sourceUnitPrice: item.precioUnitario,
            factorToStock: factorAStock,
          })
        : calculateSaleUnitQuantity({
            sourceQuantity: item.cantidad,
            sourceUnitPrice: item.precioUnitario,
            factorToStock: factorAStock,
            expectedStockUnitPrice: precio,
          });
      if (!conversionResult.success) {
        if (conversionResult.error === 'UNIT_PRICE_MISMATCH') {
          throw new ActionError(
            `El precio de "${producto.nombre}" no coincide con el vigente (${precio}). Recarga los productos e inténtalo de nuevo.`,
            'PRICE_MISMATCH',
          );
        }
        throw new ActionError(
          'La cantidad y el precio no se pueden convertir exactamente a la unidad de inventario',
          'VALIDATION_ERROR',
        );
      }
      if (conversionResult.data.stockUnitPrice !== precio) {
        overrides.push({
          productoId: producto.id,
          nombre: producto.nombre,
          precioEsperado: precio,
          precioAplicado: conversionResult.data.stockUnitPrice,
          fuente,
        });
      }
      return {
        productoId: item.productoId,
        cantidad: conversionResult.data.stockQuantity,
        precioUnitario: conversionResult.data.stockUnitPrice,
        total: conversionResult.data.lineTotal,
        unidadOrigenId: item.unidadId,
        unidadOrigenNombre: unidadOrigen.nombre,
        unidadOrigenSimbolo: unidadOrigen.simbolo,
        cantidadOrigen: item.cantidad,
        precioUnitarioOrigen: item.precioUnitario,
        factorAStockAplicado: factorAStock,
        unidadBaseIdSnapshot: producto.unidadId,
        unidadBaseNombreSnapshot: unidadBase.nombre,
        unidadBaseSimboloSnapshot: unidadBase.simbolo,
      };
    });

    const subtotalVenta = itemsData.reduce((sum, item) => sum + item.total, 0);
    const cargoTransporte = parsed.cargoTransporte ?? 0;
    const descuentoManual = parsed.descuento ?? 0;
    const maxMonto = 2147483647;
    if (descuentoManual > subtotalVenta) {
      throw new ActionError('El descuento no puede superar el subtotal de los productos.', 'VALIDATION_ERROR');
    }
    if (!Number.isSafeInteger(subtotalVenta) || subtotalVenta > maxMonto || cargoTransporte > maxMonto) {
      throw new ActionError('El importe de la venta está fuera del rango permitido.', 'VALIDATION_ERROR');
    }
    const totalVenta = subtotalVenta - descuentoManual + cargoTransporte;
    const totalCantidad = itemsData.reduce((sum, item) => sum + item.cantidad, 0);
    const esPedido = parsed.modoPedido === true;

    // VC: defensa de la invariante del recibido (el schema Zod ya la valida) y
    // derivación del vuelto desde el recibido (server es la fuente de verdad).
    const cobro = validarCobro({
      metodoPago: parsed.metodoPago ?? null,
      montoEfectivo: parsed.montoEfectivo ?? 0,
      montoRecibidoEfectivo: parsed.montoRecibidoEfectivo ?? null,
    });
    if (!cobro.ok) {
      throw new ActionError(
        'El efectivo recibido no alcanza la porción en efectivo de la venta.',
        'RECIBIDO_INSUFICIENTE',
      );
    }
    const cambioDerivado = esPedido ? null : cobro.cambio;

    // CRM-T6: validar cupón antes de la transacción (si hay cuponCodigo)
    let cuponDescuento = 0;
    let cuponIdAplicado: string | null = null;
    let cashback: BeneficioCashback | undefined;
    let cashbackContexto: Awaited<ReturnType<typeof cargarCashbackPos>> = null;
    const cuponCodigo = parsed.cuponCodigo?.trim().toUpperCase();
    const calcularCupon = (cupon: Cupon, usosPorCliente: number) => {
      const validacion = validarCupon({
        cupon: {
          ...cupon,
          tipo: cupon.tipo as CuponInfo['tipo'],
          filtros: cupon.filtros as Record<string, unknown> | null,
        },
        totalCompra: subtotalVenta,
        canal: 'POS',
        clienteId: parsed.clienteId,
        segmentoCliente,
        contexto: {
          lineas: itemsData.map((item) => ({
            productoId: item.productoId,
            categoriaId: productoPrecioMap.get(item.productoId)?.categoriaId,
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
          })),
        },
        usosPorCliente,
        ...(cupon.tipo === 'CASHBACK_PUNTOS' && cashbackContexto ? { cashback: cashbackContexto.contexto } : {}),
      });
      return {
        descuento: validacion.valido
          ? Math.min(validacion.descuento ?? 0, subtotalVenta - descuentoManual) : 0,
        cashback: validacion.valido ? validacion.cashback : undefined,
      };
    };
    if (cuponCodigo && parsed.clienteId && !esPedido && hasFeature(user, 'cupones-promociones')) {
      try {
        const cupon = await prisma.cupon.findFirst({
          where: { tenantId, codigo: cuponCodigo, activo: true },
        });
        if (cupon) {
          // Contar usos por cliente
          const usosPorCliente = parsed.clienteId
            ? await prisma.cuponUso.count({
                where: { tenantId, cuponId: cupon.cuponId, clienteId: parsed.clienteId },
              })
            : 0;

          if (cupon.tipo === 'CASHBACK_PUNTOS') {
            cashbackContexto = await cargarCashbackPos(prisma, user, tenantId, parsed.clienteId, parsed.descuento ?? 0);
          }
          const beneficio = calcularCupon(cupon, usosPorCliente);
          cuponDescuento = beneficio.descuento;
          cashback = beneficio.cashback;
          if (cuponDescuento > 0 || cashback) cuponIdAplicado = cupon.cuponId;
        }
      } catch {
        // La política del punto de venta determina si la operación puede continuar.
      }
    }
    if (parsed.cuponCodigo && !cuponIdAplicado) {
      if (puntoVenta.cuponPolitica === 'ESTRICTA') {
        throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
      }
      console.warn('Cupón no válido, se continúa sin descuento.');
    }

    // Recalcular total con descuento de cupón
    const totalVentaConCupon = totalVenta - cuponDescuento;
    if (!Number.isSafeInteger(totalVentaConCupon) || totalVentaConCupon < 0 || totalVentaConCupon > maxMonto) {
      throw new ActionError('El total de la venta está fuera del rango permitido.', 'VALIDATION_ERROR');
    }

    return {
      parsed, tenantId, hasFacturacion, esPedido, itemsData, overrides,
      clienteLimiteCredito, cambioDerivado, cuponCodigo, cuponDescuento,
      cuponIdAplicado, calcularCupon, totalVentaConCupon, totalCantidad, subtotalVenta, cargoTransporte, cashback, cashbackContexto,
    };
}

/**
 * @description Shared sales mutation service for web and mobile adapters.
 */
export const VentaMutationService = {
  async cotizarCupon({ input, user }: VentaRequest) {
    requireFeature(user, 'cupones-promociones', 'cotizar cupones');
    if (!input.cuponCodigo?.trim() || input.modoPedido) {
      throw new ActionError('Datos de cupón inválidos', 'VALIDATION_ERROR');
    }
    const { totalVentaConCupon, cuponDescuento, cashback } = await prepararVenta({ input, user });
    return { total: totalVentaConCupon, descuentoCupon: cuponDescuento, ...(cashback ? { cashbackPuntos: cashback.puntos } : {}) };
  },

  async create({ input, user, idempotencyKey }: VentaRequest & { idempotencyKey?: string }) {
    const receipt = idempotencyKey
      ? ventaMovilRecibo(requireTenant(user), user.userId, idempotencyKey, input)
      : undefined;
    if (receipt) {
      requireFeature(user, 'ventas-pos', 'realizar ventas');
      requirePermission(user, 'ventas.venta.registrar', 'registrar ventas');
      const tenantId = requireTenant(user);
      const ventaId = await receipt.find(prisma);
      if (ventaId) {
        const existing = await prisma.venta.findUnique({ where: { ventaId, tenantId } });
        if (!existing) {
          throw new ActionError('La venta registrada ya no está disponible.', 'IDEMPOTENCY_UNAVAILABLE');
        }
        return existing;
      }
    }
    const {
      parsed, tenantId, hasFacturacion, esPedido, itemsData, overrides,
      clienteLimiteCredito, cambioDerivado, cuponCodigo, cuponDescuento,
      cuponIdAplicado, calcularCupon, totalVentaConCupon, totalCantidad, subtotalVenta, cargoTransporte, cashback, cashbackContexto,
    } = await prepararVenta({ input, user }, !receipt);

    if (parsed.cashbackPuntosEsperados !== cashback?.puntos) {
      throw new ActionError('Cupón no válido; vuelve a cotizar', 'CUPON_INVALIDO');
    }
    const itemsConId: Array<(typeof itemsData)[number] & { id?: string }> = cashback
      ? itemsData.map(item => ({ ...item, id: crypto.randomUUID() })) : itemsData;
    const snapshot = cashback && cashbackContexto
      ? snapshotCashbackPos(cashbackContexto.programaId, cashback, itemsConId) : null;

    const vencimiento = parsed.tipoVencimiento ?? (parsed.fechaVencimiento ? 'fecha' : 'contra_pago');
    const facturaPositiva = Boolean(!esPedido && hasFacturacion && parsed.clienteId && totalVentaConCupon > 0);
    const facturaPendiente = facturaPositiva && vencimiento !== 'contra_pago';
    if (facturaPendiente) requireFeature(user, 'cuentas-cobrar', 'crear facturas con saldo pendiente');

    const usaCaja = (parsed.montoEfectivo ?? 0) > 0;
    const usaBanco = (parsed.montoTarjeta ?? 0) > 0 || (parsed.montoTransferencia ?? 0) > 0;
    const cobroMixtoMovil = receipt && !esPedido && usaCaja && usaBanco;

    if (!esPedido) {
      const metodos = {
        EFECTIVO: parsed.montoEfectivo ?? 0,
        TARJETA: parsed.montoTarjeta ?? 0,
        TRANSFERENCIA: parsed.montoTransferencia ?? 0,
        CREDITO: parsed.montoCredito ?? 0,
      };
      const suma = Object.values(metodos).reduce((total, monto) => total + monto, 0);
      const metodo = parsed.metodoPago;
      const sinDesglose = [parsed.montoEfectivo, parsed.montoTarjeta, parsed.montoTransferencia, parsed.montoCredito]
        .every(monto => monto == null);
      const creditoImplicito = metodo === 'CREDITO' && sinDesglose;
      const coincideTotal = metodo == null
        ? suma === 0 && (totalVentaConCupon === 0 || facturaPendiente)
        : creditoImplicito || (suma === totalVentaConCupon && (metodo === 'MIXTO' || metodos[metodo] === suma));
      const recibido = parsed.montoRecibidoEfectivo ?? 0;
      const llevaCredito = metodo === 'CREDITO' || metodos.CREDITO > 0;
      const vencimientoIncompatible = (facturaPendiente && metodo != null && metodo !== 'CREDITO')
        || (totalVentaConCupon > 0 && llevaCredito && !facturaPendiente);
      if (!coincideTotal || vencimientoIncompatible || (llevaCredito && !parsed.clienteId)
        || recibido > 2147483647 || (recibido > 0 && metodos.EFECTIVO === 0 && !(metodo === 'EFECTIVO' && totalVentaConCupon === 0))) {
        throw new ActionError('El método o los importes del cobro no coinciden con el total de la venta.',
          parsed.cuponCodigo ? 'CUPON_TOTAL_INCONSISTENTE' : 'COBRO_INCONSISTENTE');
      }
      if (cobroMixtoMovil && (!facturaPositiva || facturaPendiente ||
        ((metodos.TARJETA > 0) === (metodos.TRANSFERENCIA > 0)))) {
        throw new ActionError(
          'El cobro mixto requiere facturación, cliente y un solo medio bancario.',
          'COBRO_INCONSISTENTE',
        );
      }
      if (!cobroMixtoMovil && facturaPositiva && !facturaPendiente && usaCaja && usaBanco) {
        throw new ActionError('La factura no admite combinar caja y banco en una sola conciliación.',
          'COBRO_MIXTO_NO_CONFIGURADO');
      }
    }

    // CRM-T2: una venta al crédito exige que el tope del cliente la cubra; con
    // permiso de override solo deja rastro (el AuditLog real se escribe dentro
    // de la transacción posterior).
    let creditoOverrideUsado = false;
    let montoCreditoRequerido = 0;
    if (facturaPendiente && parsed.clienteId && clienteLimiteCredito != null) {
      const cuentasVivas = await prisma.cuentaPorCobrar.findMany({
        where: {
          tenantId,
          clienteId: parsed.clienteId,
          estado: { not: 'ANULADA' },
        },
        select: { montoDeuda: true, montoPagado: true, estado: true },
      });
      const saldoVivo = saldoVivoCliente(
        cuentasVivas.map((c) => ({
          montoDeuda: Number(c.montoDeuda),
          montoPagado: Number(c.montoPagado),
          estado: c.estado,
        })),
      );
      const requerido = totalVentaConCupon;
      montoCreditoRequerido = requerido;
      if (
        superaLimiteCredito({
          saldoVivo,
          montoRequerido: requerido,
          limiteCredito: clienteLimiteCredito,
        })
      ) {
        if (receipt || !hasPermission(user, 'ventas.venta.credito-override')) {
          throw new ActionError(
            `La venta a crédito supera el límite del cliente. Saldo: ${saldoVivo}, requerido: ${requerido}, límite: ${clienteLimiteCredito}. Solicita override al manager.`,
            'CREDITO_EXCEDIDO',
          );
        }
        creditoOverrideUsado = true;
      }
    }


    let turnoId: string | null = parsed.turnoId ?? null;
    if (receipt && !esPedido && usaCaja) {
      requireFeature(user, 'turnos-pos', 'sincronizar cobros en efectivo');
      if (!turnoId?.trim()) {
        throw new ActionError(
          'Actualiza el turno de caja y revisa el cobro antes de autorizar.',
          'NO_TURNO_ACTIVO',
        );
      }
    }
    // El móvil usa Bearer, no la sesión web de getOrCreateTurnoActivo.
    // Nunca abrir una caja como efecto de un reintento en segundo plano.
    if (receipt && !turnoId && !esPedido && hasFeature(user, 'turnos-pos')) {
      const turno = await prisma.turnoPuntoVenta.findFirst({
        where: { tenantId, puntoDeVentaId: parsed.puntoDeVentaId, estado: 'ABIERTO' },
        select: { id: true },
      });
      if (!turno) {
        throw new ActionError('Abre un turno antes de sincronizar la venta.', 'NO_TURNO_ACTIVO');
      }
      turnoId = turno.id;
    }
    if (!turnoId && !esPedido && hasFeature(user, 'turnos-pos')) {
      const turnoResult = await getOrCreateTurnoActivo({
        puntoDeVentaId: parsed.puntoDeVentaId,
        empleadoId: parsed.empleadoId,
      });
      if (!turnoResult.success) {
        throw new ActionError(turnoResult.error?.message ?? 'Debe abrir un turno antes de vender', 'NO_TURNO_ACTIVO');
      }
      turnoId = turnoResult.data.turnoId;
    }

    let ventaId: string | null = null;
    await prisma.$transaction(async (tx) => {
      if (receipt) {
        const previous = await receipt.lock(tx);
        if (previous) {
          ventaId = previous;
          return;
        }
      }
      if (turnoId) await requireOpenShift(tx, tenantId, turnoId, parsed.puntoDeVentaId);
      // CRM-T2/B4: re-validación del tope DENTRO de la transacción con el lock
      // de crédito del cliente — el saldo leído antes de abrir la transacción
      // pudo quedar obsoleto frente a otro crédito concurrente del mismo
      // cliente (venta de servicios, facturación, edición de deuda). El
      // resultado con lock es el que se audita como override.
      if (facturaPendiente && parsed.clienteId && montoCreditoRequerido > 0) {
        await lockCreditoCliente(tx, tenantId, parsed.clienteId);
        const resCredito = await exigirLimiteCredito({
          client: tx,
          tenantId,
          clienteId: parsed.clienteId,
          montoRequerido: montoCreditoRequerido,
          user,
        });
        if (receipt && resCredito.overrideUsado) {
          throw new ActionError('Revisa el límite de crédito del cliente.', 'CREDITO_EXCEDIDO');
        }
        creditoOverrideUsado = resCredito.overrideUsado;
      }

      const serie = hasFacturacion && !esPedido ? await resolverSerieYNumero(tx, tenantId) : null;

      // Fecha efectiva del devengo del costo de venta. En POS el costo se
      // devenga en la creacion (la mercaderia sale del inventario en ese
      // momento); en PVE el devengo ocurre en la entrega, que la persiste
      // aparte. La fecha se fija aqui para que el replay historico reconstruya
      // el mismo periodo sin re-derivirla de marcas de tiempo mutables.
      const fechaCostoVenta = new Date();
      const venta = await tx.venta.create({
        data: {
          tenantId,
          puntoDeVentaId: parsed.puntoDeVentaId,
          clienteId: parsed.clienteId ?? null,
          empleadoId: parsed.empleadoId ?? null,
          turnoId,
          ...(esPedido ? {} : { costoVentaFecha: fechaCostoVenta }),
          // PVE: el pedido nace sin pago; el cobro se define al facturar.
          estado: esPedido
            ? 'PEDIDO'
            : hasFacturacion && parsed.clienteId
              ? 'FACTURADA'
              : 'ENTREGADA',
          metodoPago: esPedido ? null : (parsed.metodoPago ?? null),
          montoEfectivo: esPedido ? null : (parsed.montoEfectivo ?? null),
          montoTarjeta: esPedido ? null : (parsed.montoTarjeta ?? null),
          montoTransferencia: esPedido ? null : (parsed.montoTransferencia ?? null),
          montoCredito: esPedido ? null : (parsed.montoCredito ?? null),
          // VC: vuelto documentado — el servidor deriva el cambio desde el
          // recibido (única fuente de verdad; el cliente no lo impone).
          montoRecibidoEfectivo: esPedido
            ? null
            : (parsed.montoRecibidoEfectivo ?? null),
          cambioDevuelto: esPedido ? null : cambioDerivado,
          descuento: (parsed.descuento ?? 0) + cuponDescuento,
          observaciones: parsed.observaciones ?? null,
          total: totalVentaConCupon,
          cantidad: totalCantidad,
          esVentaUnica: true,
          items: {
            create: itemsConId,
          },
        },
      });

      // Reservar antes de efectos de stock/factura; cualquier conflicto revierte la venta.
      if (cuponIdAplicado) {
        await registrarUsoCupon(tx, {
          tenantId,
          ventaId: venta.ventaId,
          cuponId: cuponIdAplicado,
          clienteId: parsed.clienteId ?? null,
          descuentoAplicado: cuponDescuento,
          canal: 'POS',
          ...(snapshot ? { cashback: snapshot } : {}),
        }, (vigente, usos) => {
          const actual = calcularCupon(vigente, usos);
          const actualSnapshot = actual.cashback && cashbackContexto
            ? snapshotCashbackPos(cashbackContexto.programaId, actual.cashback, itemsConId) : null;
          return vigente.codigo === cuponCodigo && actual.descuento === cuponDescuento
            && coincideCashback(snapshot, actualSnapshot);
        });
      }

      // CRM-T2: se persiste evidencia del override dentro de la transacción.
      if (creditoOverrideUsado) {
        await AuditLogService.logStrict(
          {
            accion: 'EXECUTE',
            entidad: 'VENTA',
            entidadId: venta.ventaId,
            usuarioId: user.userId,
            detalles: {
              tipo: 'CREDITO_OVERRIDE',
              clienteId: parsed.clienteId,
              limiteCredito: clienteLimiteCredito,
              montoRequerido: montoCreditoRequerido,
            },
          },
          tx,
        );
      }

      if (overrides.length > 0) {
        await AuditLogService.logStrict(
          {
            accion: 'EXECUTE',
            entidad: 'VENTA',
            entidadId: venta.ventaId,
            usuarioId: user.userId,
            detalles: {
              tipo: 'PRICE_OVERRIDE',
              items: overrides,
            },
          },
          tx,
        );
      }

      if (!esPedido) {
        await aplicarEfectosInventario(tx, {
          tenantId,
          ventaId: venta.ventaId,
          puntoDeVentaId: parsed.puntoDeVentaId,
          itemsData,
          userId: user.userId,
        });

        // Capa de contabilidad formal: la mercaderia que sale del inventario se
        // compensa con su costo FIFO real. La devolucion de la venta repone el
        // inventario con su propio evento (`DEVOLUCION_VENTA`).
        if ((await resolverModoTenant(tx, tenantId)) !== 'off') {
          const costoFifo = await getCostoFifoVentaValorado(tx, tenantId, venta.ventaId);
          // Una venta sin costo no tiene nada que devengar: el motor formal
          // rechaza montos cero y la transacción revertiría. El costo nulo
          // (sin valorar) mantiene el comportamiento previo (falla al postear).
          if (costoFifo && costoFifo.cantidad > 0 && costoFifo.montoFuncional !== 0) {
            await emitirCostoVenta(
              tx,
              { tenantId, userId: user.userId || 'sistema' },
              {
                ventaId: venta.ventaId,
                fecha: venta.createdAt,
                costoFifo: costoFifo.montoFuncional,
                monedaFuncional: costoFifo.monedaFuncional,
              },
            );
          }
        }
      }


      if (hasFacturacion && parsed.clienteId && serie) {
        const factura = await tx.factura.create({
          data: {
            tenantId,
            serieId: serie.serieId,
            numeroConsecutivo: serie.numeroConsecutivo,
            numeroFactura: serie.numeroFactura,
            tipoDocumento: 'FACTURA',
            ventaId: venta.ventaId,
            clienteId: parsed.clienteId,
            subtotal: subtotalVenta,
            descuento: (parsed.descuento ?? 0) + cuponDescuento,
            cargoTransporte,
            total: totalVentaConCupon,
            estado: totalVentaConCupon === 0 ? 'PAGADA' : 'PENDIENTE',
            creadoPor: user.userId || 'sistema',
            fechaVencimiento: facturaPendiente && parsed.fechaVencimiento ? new Date(parsed.fechaVencimiento) : null,
            cuentaBancariaId: parsed.cuentaBancariaId || null,
          },
        });

        if (facturaPositiva) {
          await applyFacturacionCobroWorkflow(tx, {
            ventaId: venta.ventaId,
            facturaId: factura.idFactura,
            clienteId: parsed.clienteId,
            montoTotal: totalVentaConCupon,
            usuarioId: user.userId || 'sistema',
            tenantId,
            observaciones: parsed.observaciones,
            tipoVencimiento: vencimiento,
            claseTesoreria: facturaPendiente ? undefined : usaCaja ? 'caja' : 'banco',
            ...(cobroMixtoMovil ? { cobroMixto: {
              efectivo: parsed.montoEfectivo ?? 0,
              banco: (parsed.montoTarjeta ?? 0) + (parsed.montoTransferencia ?? 0),
            } } : {}),
            fechaVencimiento: parsed.fechaVencimiento || undefined,
            cuentaBancariaId: parsed.cuentaBancariaId || undefined,
            fechaEmision: factura.fechaEmision,
          });
        }
      }

      // Conserva CDP para planes de lealtad legacy y para CRM sin programa de puntos.
      if (parsed.clienteId && !esPedido) {
        const compra = { clienteId: parsed.clienteId, ventaId: venta.ventaId, tenantId };
        const lealtad = hasFeature(user, 'lealtad-programa');
        if (lealtad || hasFeature(user, 'crm-cdp')) await registrarCompraEnPerfil(tx, compra);
        if (lealtad) await acumularPuntosPorCompraTx(tx, compra);
        if (snapshot) await otorgarCashbackPorUso(tx, compra);
        await retenerEventosCompra(tx, compra,
          hasFeature(user, 'automatizacion-triggers') || hasFeature(user, 'automatizacion-webhooks'));
      }
      if (receipt) await receipt.save(tx, venta.ventaId);
      ventaId = venta.ventaId;
    });

    // Re-consultar la venta completa para el retorno
    if (ventaId) {
      return prisma.venta.findUnique({
        where: { ventaId },
      });
    }
    throw new ActionError('Venta no creada', 'INTERNAL_ERROR');
  },

  /**
   * @description Updates the basic mutable fields of a sale.
   */
  async update({
    input,
    user,
  }: {
    input: { ventaId: string } & Partial<{ observaciones: string; descuento: number }>;
    user: AuthenticatedUser;
  }) {
    requireFeature(user, 'ventas-pos', 'editar ventas');
    requirePermission(user, 'ventas.venta.editar', 'editar ventas');
    // No permitir que una propiedad extra del payload reabra el marcador CDP o el estado.
    const { ventaId, observaciones, descuento } = input;
    const data: Prisma.VentaUpdateInput = observaciones !== undefined ? { observaciones } : {};
    const tenantId = requireTenant(user);
    const where: Prisma.VentaWhereUniqueInput = { ventaId, tenantId, deletedAt: null };
    const existing = await prisma.venta.findFirst({
      where,
      select: { ventaId: true, estado: true, total: true, descuento: true, items: { select: { total: true } } },
    });

    if (!existing) {
      throw new ActionError('Venta no encontrada', 'NOT_FOUND');
    }

    if (descuento !== undefined && descuento !== (existing.descuento ?? 0)) {
      if (existing.estado !== 'PEDIDO') {
        throw new ActionError('El descuento de una venta confirmada no se puede modificar', 'VALIDATION_ERROR');
      }
      const bruto = existing.items.reduce((suma, item) => suma + item.total, 0);
      const previo = existing.descuento ?? 0;
      const totalNuevo = (existing.total ?? 0) + previo - descuento;
      if (!Number.isSafeInteger(descuento) || descuento < 0 || descuento > bruto ||
          existing.total === null || existing.items.length === 0 ||
          existing.total + previo < bruto || totalNuevo < 0 || totalNuevo > 2147483647) {
        throw new ActionError('Descuento o total de pedido inválido', 'VALIDATION_ERROR');
      }
      data.descuento = descuento;
      data.total = totalNuevo;
      // Compare-and-set: no cambiar el neto si el pedido fue entregado o editado.
      Object.assign(where, { estado: 'PEDIDO', total: existing.total, descuento: existing.descuento });
    }

    return prisma.venta.update({ where, data, select: VENTA_SELECT });
  },

  /**
   * @description Anula una venta aplicando la reversión según su estado del ciclo
   * de vida (PEDIDO sin efectos; ENTREGADA/FACTURADA con reversión completa).
   * Delega en VentaLifecycleService.anularVentaPorEstado (PVE).
   */
  async cancel({
    input,
    user,
  }: {
    input: AnularVentaInput;
    user: AuthenticatedUser;
  }) {
    return VentaLifecycleService.anularVentaPorEstado({
      ventaId: input.ventaId,
      motivo: input.motivo,
      user,
    });
  },
};
