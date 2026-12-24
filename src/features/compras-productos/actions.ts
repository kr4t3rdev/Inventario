/**
 * @description Server Actions para compras de productos.
 *
 * @module features/compras-productos/actions
 */
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { hasFeature, requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { calcularPrecioCostoCompra } from '@/lib/inventory-cost-utils';
import { applyAnticipoAllocations } from '@/lib/services/anticipos-workflow';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { applyPagoGastoWorkflow } from '@/lib/services/pago-gastos-workflow';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import { crearLoteDesdeEntrada, deriveLoteCodigo } from '@/features/inventario/lotes';
import {
  recalcularAgregadosFacturadosDeOrden,
  reconciliarCostosRecepcionConFactura,
} from '@/lib/services/reconciliar-costos-recepcion';
import { lockInventoryProducts } from '@/lib/services/inventory-product-lock';
import { getStockTotalProducto } from '@/lib/services/stock-ubicacion-queries';
import { recordCostChange, CostChangeReason } from '@/lib/cost-history-utils';
import { hasUnrevertedAnticipoExecution } from '@/lib/services/anticipos-guards';
import { FORMA_PAGO_ANTICIPO_PAGO } from '@/lib/constants/anticipos';
import { purchasePayableFxFields } from '@/features/contabilidad-formal/lib/purchase-fx-evidence';
import { emitirReconocimientoCompra } from '@/features/contabilidad-formal/services/purchase-posting-service';
import { reverseFormalEntries } from '@/features/contabilidad-formal/services/reversal-service';
import { sincronizarProveedorProductos } from '@/features/vendors/pricelist';
import { isCompatibleUnitConversion } from '@/lib/inventory-unit-conversion-compatibility';
import { calculateUnitQuantityCost } from '@/lib/unit-quantity-cost';
import { createCompraProductoSchema, updateCompraProductoSchema } from './schemas';
import type { CreateCompraProductoInput, UpdateCompraProductoInput } from './schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const COMPRA_INCLUDE = {
  proveedor: { select: { vendorId: true, nombre: true } },
  items: { include: { producto: { select: { id: true, nombre: true } } } },
} as const;

export const getComprasProductosAction = withAction(async (
  input: {
    search?: string; tipoOperacion?: string; estado?: string; formaPago?: string;
    proveedorId?: string; fechaDesde?: string; fechaHasta?: string;
    montoMin?: number; montoMax?: number; page?: number; limit?: number;
  } = {},
  user: AuthenticatedUser
) => {
  const tenantId = requireTenant(user);
  const page = input.page || 1;
  const limit = input.limit || 20;
  const skip = (page - 1) * limit;

  const where: Prisma.CompraDocumentoWhereInput = {
    tenantId,
    deletedAt: null,
    ...(input.tipoOperacion ? { tipoOperacion: input.tipoOperacion } : {}),
    ...(input.estado ? { estado: input.estado } : {}),
    ...(input.formaPago ? { formaPago: input.formaPago } : {}),
    ...(input.proveedorId ? { proveedorId: input.proveedorId } : {}),
    ...(input.fechaDesde || input.fechaHasta
      ? {
          fechaCompra: {
            ...(input.fechaDesde ? { gte: new Date(input.fechaDesde) } : {}),
            ...(input.fechaHasta ? { lte: new Date(input.fechaHasta) } : {}),
          },
        }
      : {}),
    ...(input.montoMin !== undefined || input.montoMax !== undefined
      ? {
          total: {
            ...(input.montoMin !== undefined ? { gte: input.montoMin } : {}),
            ...(input.montoMax !== undefined ? { lte: input.montoMax } : {}),
          },
        }
      : {}),
  };
  if (input.search) {
    where.OR = [
      { numeroFactura: { contains: input.search, mode: 'insensitive' } },
      { items: { some: { producto: { nombre: { contains: input.search, mode: 'insensitive' } } } } },
      { proveedor: { nombre: { contains: input.search, mode: 'insensitive' } } },
    ];
  }

  const [compras, total] = await Promise.all([
    prisma.compraDocumento.findMany({ where, include: COMPRA_INCLUDE, orderBy: { fechaCompra: 'desc' }, skip, take: limit }),
    prisma.compraDocumento.count({ where }),
  ]);

  return { compras, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
});

export const getCompraProductoByIdAction = withAction(async (id: string, user: AuthenticatedUser) => {
  const tenantId = requireTenant(user);
  const compra = await prisma.compraDocumento.findFirst({
    where: { compraDocumentoId: id, tenantId, deletedAt: null },
    include: {
      // @ts-expect-error Prisma include typing omits pagoGastos in this composite helper include.
      ...COMPRA_INCLUDE, pagoGastos: true
    },
  });
  if (!compra) throw new ActionError('Compra no encontrada', 'NOT_FOUND');
  return compra;
});

export const createCompraProductoAction = withAction(async (input: CreateCompraProductoInput, user: AuthenticatedUser) => {
  const parsed = createCompraProductoSchema.parse(input);
  const tenantId = requireTenant(user);

  if (parsed.claveIdempotencia) {
    const existente = await prisma.compraDocumento.findFirst({
      where: { tenantId, claveIdempotencia: parsed.claveIdempotencia },
      include: COMPRA_INCLUDE,
    });
    if (existente) return existente;
  }

  if (parsed.formaPago === 'PAGO_PARCIAL') {
    requireFeature(user, 'cuentas-pagar', 'crear cuentas por pagar desde compras');
  }
  if (parsed.formaPago === 'PAGO_COMPLETO') {
    requireFeature(user, 'contabilidad', 'registrar pagos completos de compras');
  }
  const rastreaLotes = hasFeature(user, 'lotes-series');

  const proveedor = await prisma.vendor.findFirst({ where: { vendorId: parsed.proveedorId, tenantId } });
  if (!proveedor) throw new ActionError('Proveedor no encontrado', 'NOT_FOUND');
  if (parsed.ordenCompraId) {
    requireFeature(user, 'ordenes-compra', 'facturar órdenes de compra');
  }
  const usaUnidades = parsed.items.some((item) => item.unidadId);
  if (usaUnidades) {
    requireFeature(user, 'unidades', 'conversiones de unidades');
    if (parsed.ordenCompraId) {
      throw new ActionError(
        'Las conversiones de unidades aún no están disponibles para facturas de órdenes de compra',
        'VALIDATION_ERROR',
      );
    }
  }

  const productos = new Map<string, any>();
  for (const item of parsed.items) {
    if (!productos.has(item.productoId)) {
      const producto = await prisma.producto.findFirst({
        where: { id: item.productoId, tenantId },
      });
      if (!producto) {
        throw new ActionError(`Producto ${item.productoId} no encontrado`, 'NOT_FOUND');
      }
      productos.set(item.productoId, producto);
    }
  }

  try {
    const resultado = await prisma.$transaction(async (tx: any) => {
      // La aplicación del anticipo comparte el lock de contabilidad con su
      // financiación y el reverso de reposiciones: contabilidad precede a OC/productos.
      if (parsed.formaPago === FORMA_PAGO_ANTICIPO_PAGO && parsed.anticipoPagoId) {
        await acquireAccountingTenantLock(tx, tenantId);
      }
      if (parsed.formaPago === 'PAGO_COMPLETO') {
        const accountingPolicy = await tx.tenantAccountingPolicy.findUnique({
          where: { tenantId },
          select: { functionalCurrencyCode: true },
        });
        const functionalCurrency = accountingPolicy?.functionalCurrencyCode?.trim().toUpperCase();
        if (functionalCurrency && functionalCurrency !== 'CUP') {
          throw new ActionError(
            'El flujo de pago completo de compras requiere moneda funcional CUP',
            'PAYMENT_FUNCTIONAL_CURRENCY_UNSUPPORTED',
          );
        }

        // Sin lock temprano: applyPagoGastoWorkflow bloquea CuentaBancaria en su
        // orden canónico (después de GastoCompra/CxP) para evitar inversión con
        // el flujo de restock, que muta stock antes de bloquear la cuenta.
        const [cuentaPago, tipoPago] = await Promise.all([
          tx.cuentaBancaria.findFirst({
            where: { cuentaId: parsed.cuentaId, tenantId, isActive: true },
            select: { cuentaId: true, moneda: true },
          }),
          tx.tipoPago.findFirst({
            where: { tipoId: parsed.tipoPagoId, tenantId, isActive: true },
            select: { tipoId: true },
          }),
        ]);

        if (!cuentaPago) {
          throw new ActionError('La cuenta bancaria no existe o está inactiva', 'PAYMENT_ACCOUNT_INVALID');
        }
        if (!tipoPago) {
          throw new ActionError('El tipo de pago no existe o está inactivo', 'PAYMENT_TYPE_INVALID');
        }

        const monedaCuenta = cuentaPago.moneda.trim().toUpperCase();
        if (monedaCuenta !== parsed.moneda && monedaCuenta !== 'CUP') {
          throw new ActionError(
            'La cuenta debe estar en la moneda de la compra o en CUP',
            'PAYMENT_CURRENCY_MISMATCH',
          );
        }
      }

      // Recepción y factura siguen orden OC → productos. La compra directa
      // comparte el mismo bloqueo de producto con reposiciones y FIFO.
      if (parsed.ordenCompraId) {
        const locked = await tx.ordenCompra.updateMany({
          where: { id: parsed.ordenCompraId, tenantId },
          data: { updatedAt: new Date() },
        });
        if (locked.count === 0) throw new ActionError('Orden de compra no encontrada', 'NOT_FOUND');
      }
      for (const productoId of [...productos.keys()].sort()) {
        await tx.$queryRaw`SELECT "id" FROM "Producto" WHERE "id" = ${productoId} AND "tenantId" = ${tenantId} FOR NO KEY UPDATE`;
        const actual = await tx.producto.findFirst({ where: { id: productoId, tenantId } });
        if (!actual) throw new ActionError(`Producto ${productoId} no encontrado`, 'NOT_FOUND');
        productos.set(productoId, actual);
      }

      const unidades = new Map<string, any>();
      const leerUnidad = async (unidadId: string) => {
        if (!unidades.has(unidadId)) {
          const unidad = await tx.unidad.findFirst({ where: { tenantId, unidadId } });
          unidades.set(unidadId, unidad);
        }
        return unidades.get(unidadId);
      };
      const itemsNormalizados = [] as Array<{
        productoId: string;
        cantidad: number;
        precioCosto: number;
        totalLinea: number;
        codigoLote?: string;
        fechaVencimiento?: Date;
        traza?: {
          unidadOrigenId: string;
          unidadOrigenNombre: string;
          unidadOrigenSimbolo: string;
          cantidadOrigen: number;
          precioUnitarioOrigen: number;
          factorAStockAplicado: string;
          unidadBaseIdSnapshot: string;
          unidadBaseNombreSnapshot: string;
          unidadBaseSimboloSnapshot: string;
        };
      }>;
      for (const item of parsed.items) {
        if (!item.unidadId) {
          itemsNormalizados.push({
            productoId: item.productoId,
            cantidad: item.cantidad,
            precioCosto: item.precioCosto,
            totalLinea: item.cantidad * item.precioCosto,
            codigoLote: item.codigoLote,
            fechaVencimiento: item.fechaVencimiento,
          });
          continue;
        }

        const producto = productos.get(item.productoId);
        if (!producto?.unidadId) {
          throw new ActionError('El producto no tiene una unidad base de inventario configurada', 'VALIDATION_ERROR');
        }
        const unidadOrigen = await leerUnidad(item.unidadId);
        const unidadBase = item.unidadId === producto.unidadId
          ? unidadOrigen
          : await leerUnidad(producto.unidadId);
        const conversion = item.unidadId === producto.unidadId
          ? null
          : await tx.unidadConversion.findFirst({
              where: {
                tenantId,
                productoId: item.productoId,
                baseUnidadId: producto.unidadId,
                unidadId: item.unidadId,
              },
            });
        if (!unidadOrigen || !unidadBase || (item.unidadId !== producto.unidadId && !conversion)) {
          throw new ActionError('No existe una conversión válida para la unidad seleccionada', 'VALIDATION_ERROR');
        }

        const factorAStock = conversion?.factorAStock.toFixed(8) ?? '1';
        const compatible = isCompatibleUnitConversion({
          tenantId,
          productId: item.productoId,
          stockUnitId: producto.unidadId,
          stockUnitDimension: unidadBase.dimension,
          sourceTenantId: unidadOrigen.tenantId,
          sourceUnitId: item.unidadId,
          sourceUnitDimension: unidadOrigen.dimension,
          conversionTenantId: conversion?.tenantId ?? tenantId,
          conversionProductId: conversion?.productoId ?? item.productoId,
          conversionStockUnitId: conversion?.baseUnidadId ?? producto.unidadId,
          factorToStock: factorAStock,
        });
        if (!compatible) {
          throw new ActionError('La conversión no corresponde al producto, tenant o unidad base actual', 'VALIDATION_ERROR');
        }

        const converted = calculateUnitQuantityCost({
          sourceQuantity: item.cantidad,
          sourceUnitPrice: item.precioCosto,
          factorToStock: factorAStock,
        });
        if (!converted.success) {
          throw new ActionError(
            'La cantidad o el costo convertido no se puede representar exactamente con las unidades actuales',
            'VALIDATION_ERROR',
          );
        }
        itemsNormalizados.push({
          productoId: item.productoId,
          cantidad: converted.data.stockQuantity,
          precioCosto: converted.data.stockUnitPrice,
          totalLinea: converted.data.lineTotal,
          codigoLote: item.codigoLote,
          fechaVencimiento: item.fechaVencimiento,
          traza: {
            unidadOrigenId: item.unidadId,
            unidadOrigenNombre: unidadOrigen.nombre,
            unidadOrigenSimbolo: unidadOrigen.simbolo,
            cantidadOrigen: item.cantidad,
            precioUnitarioOrigen: item.precioCosto,
            factorAStockAplicado: factorAStock,
            unidadBaseIdSnapshot: producto.unidadId,
            unidadBaseNombreSnapshot: unidadBase.nombre,
            unidadBaseSimboloSnapshot: unidadBase.simbolo,
          },
        });
      }

      const agregados = new Map<string, { cantidad: number; costoTotal: number }>();
      for (const item of itemsNormalizados) {
        const actual = agregados.get(item.productoId) ?? { cantidad: 0, costoTotal: 0 };
        actual.cantidad += item.cantidad;
        actual.costoTotal += item.totalLinea;
        agregados.set(item.productoId, actual);
      }
      const total = itemsNormalizados.reduce((sum, item) => sum + item.totalLinea, 0);
      const cantidadTotal = itemsNormalizados.reduce((sum, item) => sum + item.cantidad, 0);
      if (
        !Number.isSafeInteger(total) || total > 2_147_483_647 ||
        !Number.isSafeInteger(cantidadTotal) || cantidadTotal > 2_147_483_647
      ) {
        throw new ActionError(
          'El total o la cantidad de la compra excede el contrato de centavos enteros',
          'VALIDATION_ERROR',
        );
      }

      if (parsed.ordenCompraId) {
        const ordenVinculada: Prisma.OrdenCompraGetPayload<{
          include: { items: { include: { recepciones: true } } };
        }> | null = await tx.ordenCompra.findFirst({
          where: { id: parsed.ordenCompraId, tenantId },
          include: { items: { include: { recepciones: true } } },
        });
        if (!ordenVinculada) {
          throw new ActionError('Orden de compra no encontrada', 'NOT_FOUND');
        }
        const conRecepcion = ordenVinculada.items.some(linea =>
          linea.recepciones.some(recepcion => recepcion.cantidad > 0),
        );
        if (!['PARCIAL', 'RECIBIDA', 'CANCELADA'].includes(ordenVinculada.estado) || !conRecepcion) {
          throw new ActionError(
            'La orden debe tener al menos una recepción antes de facturarse',
            'ORDEN_SIN_RECEPCION',
          );
        }
        if (ordenVinculada.proveedorId !== parsed.proveedorId) {
          throw new ActionError('El proveedor no coincide con la orden de compra', 'VALIDATION_ERROR');
        }

        const facturadoPorProducto = new Map<string, number>();
        const facturasPrevias = await tx.compraDocumento.findMany({
          where: { ordenCompraId: parsed.ordenCompraId, tenantId, deletedAt: null, estado: { not: 'ANULADA' } },
          select: { items: { select: { productoId: true, cantidad: true } } },
        });
        for (const factura of facturasPrevias) {
          for (const linea of factura.items) {
            facturadoPorProducto.set(
              linea.productoId,
              (facturadoPorProducto.get(linea.productoId) ?? 0) + linea.cantidad,
            );
          }
        }

        for (const [productoId, solicitado] of agregados) {
          const ordenItems = ordenVinculada.items.filter(linea => linea.productoId === productoId);
          const recibido = ordenItems.reduce((total, linea) =>
            total + linea.recepciones.reduce((sum, recepcion) => sum + recepcion.cantidad, 0), 0);
          const disponible = recibido - (facturadoPorProducto.get(productoId) ?? 0);
          if (ordenItems.length === 0 || solicitado.cantidad > disponible) {
            const nombre = productos.get(productoId)?.nombre ?? productoId;
            throw new ActionError(
              `La factura excede la cantidad pendiente para ${nombre} (disponible: ${Math.max(disponible, 0)})`,
              'FACTURA_EXCEDE_RECEPCION',
            );
          }
        }
      }

      const compra = await tx.compraDocumento.create({
        data: {
          tenantId,
          proveedorId: parsed.proveedorId,
          numeroFactura: parsed.numeroFactura || '',
          facturaUrl: parsed.facturaUrl || '',
          formaPago: parsed.formaPago,
          moneda: parsed.moneda,
          estado: parsed.estado,
          total,
          descripcion: parsed.descripcionCompra || null,
          ordenCompraId: parsed.ordenCompraId,
          claveIdempotencia: parsed.claveIdempotencia || null,
          fechaCompra: new Date(),
          tipoOperacion: 'REGULAR',
        },
      });

      const compraItems = [] as Array<{ compraDocumentoItemId: string }>
      for (const item of itemsNormalizados) {
        const compraItem = await tx.compraDocumentoItem.create({
          data: {
            tenantId,
            compraDocumentoId: compra.compraDocumentoId,
            productoId: item.productoId,
            cantidad: item.cantidad,
            precioUnitario: item.precioCosto,
            totalLinea: item.totalLinea,
            ...(item.traza ?? {}),
          },
        });
        compraItems.push(compraItem);
      }
      await sincronizarProveedorProductos(tx, {
        tenantId,
        proveedorId: parsed.proveedorId,
        compraDocumentoId: compra.compraDocumentoId,
        moneda: parsed.moneda,
        items: itemsNormalizados.map((item) => ({
          productoId: item.productoId,
          precioUnitario: item.precioCosto,
        })),
      });
      const diferenciasRecepcion = parsed.ordenCompraId
        ? await reconciliarCostosRecepcionConFactura(tx, {
          tenantId,
          ordenId: parsed.ordenCompraId,
          fechaFactura: compra.fechaCompra,
          moneda: parsed.moneda,
          tasaCambio: parsed.tasaCambio,
          items: itemsNormalizados.map((item, index) => ({
            compraDocumentoItemId: compraItems[index].compraDocumentoItemId,
            productoId: item.productoId,
            cantidad: item.cantidad,
            precioUnitario: item.precioCosto,
          })),
        })
        : null;

      const compraCompleta = await tx.compraDocumento.findUnique({
        where: { compraDocumentoId: compra.compraDocumentoId },
        include: COMPRA_INCLUDE,
      });

      for (const [productoId, agregado] of agregados) {
        const producto = productos.get(productoId);
        const stockAntes = await getStockTotalProducto(tx, { tenantId, productoId });
        const montoDiferencia = diferenciasRecepcion?.get(productoId) ?? 0;
        const precioCostoNuevo = parsed.ordenCompraId
          ? stockAntes > 0
            // Equivale a distribuir el delta unitario sin exceder el stock restante.
            ? new Prisma.Decimal(producto.precioCosto).plus(new Prisma.Decimal(montoDiferencia).div(Math.max(agregado.cantidad, stockAntes))).toDecimalPlaces(4).toNumber()
            : producto.precioCosto
          : calcularPrecioCostoCompra({
              stockAntes,
              precioCostoActual: producto.precioCosto,
              cantidadCompra: agregado.cantidad,
              costoUnitario: agregado.costoTotal / agregado.cantidad,
            }).precioCostoNuevo;
        await tx.producto.update({
          where: { id: producto.id },
          data: { precioCosto: precioCostoNuevo, stock: stockAntes + (parsed.ordenCompraId ? 0 : agregado.cantidad) },
        });

        if (precioCostoNuevo !== producto.precioCosto) {
          try {
            await recordCostChange(tx, {
              productoId: producto.id,
              oldPrecioCosto: producto.precioCosto,
              newPrecioCosto: precioCostoNuevo,
              oldPrecioVenta: producto.precioVenta,
              newPrecioVenta: producto.precioVenta,
              reason: CostChangeReason.RESTOCK,
              changedBy: user.userId || 'system',
              notes: `Compra x${agregado.cantidad} - Factura ${parsed.numeroFactura || 'N/A'}`,
            });
          } catch (error) {
            console.error('Error registrando cost history (no bloqueante):', error);
          }
        }
      }

      // Una factura vinculada documenta lo recibido y no crea otra entrada.
      for (const [idx, item] of itemsNormalizados.entries()) {
        const producto = productos.get(item.productoId);
      if (!parsed.ordenCompraId) {
        await upsertStockUbicacion(tx, {
            tenantId,
            productoId: item.productoId,
            tipoUbicacion: 'almacen',
            ubicacionId: producto.almacenId,
            modo: 'increment',
            delta: item.cantidad,
        });

        await registrarMovimiento(tx, {
          tenantId,
            productoId: item.productoId,
          tipoOrigen: 'COMPRA',
          origenId: compra.compraDocumentoId,
          tipoUbicacion: 'almacen',
            ubicacionId: producto.almacenId,
          cantidad: item.cantidad,
            costoUnitario: item.precioCosto,
          secuencia: `ITEM-${idx}`,
          creadoPorId: user.userId,
        });
        if (rastreaLotes) {
          await crearLoteDesdeEntrada(tx, {
            tenantId,
            productoId: item.productoId,
            cantidad: item.cantidad,
            codigo: item.codigoLote || deriveLoteCodigo({
              factura: parsed.numeroFactura || compra.compraDocumentoId,
              fecha: compra.fechaCompra ?? new Date(),
              linea: idx,
            }),
            fechaVencimiento: item.fechaVencimiento,
            compraItemId: compraItems[idx]?.compraDocumentoItemId,
          });
        }
      }
      }

      let gastoCompraId: string | null = null;
      let cuentaPorPagarId: string | null = null;

      if (parsed.formaPago === 'PAGO_COMPLETO' || parsed.formaPago === 'PAGO_PARCIAL') {
      const now = new Date();
      const periodo = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const primeraLinea = parsed.items[0];

      const gastoCompra = await tx.gastoCompra.create({
        data: {
          tenantId,
            productoId: primeraLinea.productoId,
          vendorId: parsed.proveedorId,
            cantidad: cantidadTotal,
            precioUnitario: new Prisma.Decimal(total).div(cantidadTotal).toDecimalPlaces(4),
          total,
          fechaCompra: now,
          descripcion: `Compra #${compra.compraDocumentoId}`,
          periodo,
          numeroFactura: parsed.numeroFactura || undefined,
        },
      });
      gastoCompraId = gastoCompra.gastoCompraId;

      await tx.compraDocumento.update({
        where: { compraDocumentoId: compra.compraDocumentoId },
        data: { gastoCompraId: gastoCompra.gastoCompraId },
      });

      if (parsed.formaPago === 'PAGO_COMPLETO' || parsed.formaPago === 'PAGO_PARCIAL') {
        const policy = await tx.tenantAccountingPolicy.findUnique({
          where: { tenantId }, select: { functionalCurrencyCode: true },
        });
        const currency = policy?.functionalCurrencyCode?.trim().toUpperCase() || null;
        const fxFields = purchasePayableFxFields({
          monto: total, moneda: parsed.moneda, tasaCambio: parsed.tasaCambio, fecha: compra.fechaCompra,
        }, currency);
        const cxp = await tx.cuentaPorPagar.create({
          data: {
            tenantId,
            numeroFactura: parsed.numeroFactura || '',
            gastoCompraId: gastoCompra.gastoCompraId,
            montoDeuda: total,
            saldoPendiente: total,
            moneda: parsed.moneda,
            estado: 'PENDIENTE',
            tipo: 'compra',
            proveedorId: parsed.proveedorId,
            proveedorNombre: proveedor.nombre,
            ...fxFields,
          },
        });
        cuentaPorPagarId = cxp.cuentaPorPagarId;

        await tx.compraDocumento.update({
          where: { compraDocumentoId: compra.compraDocumentoId },
          data: { cuentaPorPagarId: cxp.cuentaPorPagarId },
        });
      }
      }

      if (parsed.formaPago === 'PAGO_COMPLETO') {
        if (!gastoCompraId || !cuentaPorPagarId || !parsed.cuentaId || !parsed.tipoPagoId) {
          throw new ActionError('No se pudo preparar el pago completo de la compra', 'PAYMENT_SETUP_FAILED');
        }

        await applyPagoGastoWorkflow(tx, {
          tipoGasto: 'compra',
          referenciaId: gastoCompraId,
          gastoCompraId,
          cuentaPorPagarId,
          reconciliadoPor: user.userId || 'system',
          descripcion: `Pago de compra #${compra.compraDocumentoId}`,
          monto: total,
          moneda: parsed.moneda,
          tasaCambio: parsed.tasaCambio,
          tenantId,
          fechaPago: compra.fechaCompra,
          estado: 'PAGADA',
          cuentaId: parsed.cuentaId,
          tipoPagoId: parsed.tipoPagoId,
          observaciones: parsed.descripcionCompra,
        });
      }

      if (parsed.formaPago === FORMA_PAGO_ANTICIPO_PAGO && parsed.anticipoPagoId) {
      const hasAnticipo = await hasUnrevertedAnticipoExecution(tx, parsed.idempotencyKey!);
      if (!hasAnticipo) {
        await applyAnticipoAllocations(tx, [{ anticipoId: parsed.anticipoPagoId, montoAplicado: total }], {
          tenantId,
          documentoDestinoId: compra.compraDocumentoId, contexto: 'COMPRA_PRODUCTO',
          idempotencyKey: parsed.idempotencyKey,
          usuarioId: user.userId, observaciones: `Pago de compra ${compra.compraDocumentoId}`,
        });
      }
      }

      if (
        parsed.formaPago === 'PAGO_COMPLETO' ||
        parsed.formaPago === 'PAGO_PARCIAL' ||
        parsed.formaPago === FORMA_PAGO_ANTICIPO_PAGO
      ) {
        await emitirReconocimientoCompra(
          tx,
          { tenantId, userId: user.userId || 'system' },
          {
            compraDocumentoId: compra.compraDocumentoId,
            fecha: compra.fechaCompra,
            monto: total,
            moneda: parsed.moneda,
            tasaCambio: parsed.tasaCambio,
          },
        );
      }

      return compraCompleta;
    }, usaUnidades ? { isolationLevel: 'Serializable' } : undefined);

    revalidatePath('/busy/compras-productos');
    return resultado;
  } catch (error: unknown) {
    if ((error as { code?: string })?.code === 'P2002' && parsed.claveIdempotencia) {
      const existente = await prisma.compraDocumento.findFirst({
        where: { tenantId, claveIdempotencia: parsed.claveIdempotencia },
        include: COMPRA_INCLUDE,
      });
      if (existente) return existente;
    }
    throw error;
  }
});

export const updateCompraProductoAction = withAction(async (input: UpdateCompraProductoInput, user: AuthenticatedUser) => {
  const parsed = updateCompraProductoSchema.parse(input);
  const { compraDocumentoId, ...data } = parsed;
  const tenantId = requireTenant(user);

  const updateData: Prisma.CompraDocumentoUpdateInput = {};
  if (data.numeroFactura !== undefined) updateData.numeroFactura = data.numeroFactura;
  if (data.facturaUrl !== undefined) updateData.facturaUrl = data.facturaUrl;
  if (data.descripcion !== undefined) updateData.descripcion = data.descripcion;
  if (data.formaPago !== undefined) updateData.formaPago = data.formaPago;
  if (data.estado !== undefined) updateData.estado = data.estado;

  if (data.formaPago !== undefined || data.estado === 'PAGADA') {
    const updated = await prisma.$transaction(async (tx: any) => {
      const existing = await tx.compraDocumento.findFirst({
        where: { compraDocumentoId, tenantId },
        include: { cuentaPorPagar: true },
      });
      if (!existing) throw new ActionError('Compra no encontrada', 'NOT_FOUND');

      if (data.estado === 'PAGADA' && data.formaPago === undefined &&
          (existing.formaPago === 'PAGO_PARCIAL' || existing.cuentaPorPagarId)) {
        validarCompraLiquidada(existing);
      }

      if (data.formaPago !== undefined && data.formaPago !== existing.formaPago) {
        if (existing.formaPago === 'PAGO_PARCIAL' || data.formaPago === 'PAGO_PARCIAL') {
          requireFeature(user, 'cuentas-pagar', 'modificar cuentas por pagar vinculadas a compras');
        }
        await reconcileFormaPago(tx, existing, data.formaPago ?? '');
        if (existing.formaPago === 'PAGO_PARCIAL' && data.formaPago === 'PAGO_COMPLETO') {
          updateData.estado = 'PAGADA';
        } else if (data.formaPago === 'PAGO_PARCIAL') {
          updateData.estado = 'PENDIENTE';
        }
      }

      return tx.compraDocumento.update({
        where: { compraDocumentoId },
        data: updateData,
        include: COMPRA_INCLUDE,
      });
    });

    revalidatePath('/busy/compras-productos');
    return updated;
  }

  const existing = await prisma.compraDocumento.findFirst({
    where: { compraDocumentoId, tenantId },
  });
  if (!existing) throw new ActionError('Compra no encontrada', 'NOT_FOUND');

  const updated = await prisma.compraDocumento.update({
    where: { compraDocumentoId },
    data: updateData,
    include: COMPRA_INCLUDE,
  });

  revalidatePath('/busy/compras-productos');
  return updated;
});

function validarCompraLiquidada(compra: {
  cuentaPorPagarId: string | null;
  cuentaPorPagar: { montoPagado: unknown; saldoPendiente: unknown; montoDeuda: unknown } | null;
}): void {
  if (!compra.cuentaPorPagarId || !compra.cuentaPorPagar) {
    throw new ActionError(
      'La compra no tiene cuenta por pagar asociada pero la forma de pago es PAGO_PARCIAL. Inconsistencia de datos.',
      'DATA_INCONSISTENCY',
    );
  }

  const cxp = compra.cuentaPorPagar;
  const montoPagado = Number(cxp.montoPagado ?? 0);
  const saldoPendiente = Number(cxp.saldoPendiente);
  const montoDeuda = Number(cxp.montoDeuda);
  if (montoPagado > 0.01 && saldoPendiente > 0.01) {
    throw new ActionError(
      'La cuenta por pagar tiene pagos parciales; liquide el saldo restante desde Contabilidad antes de marcar la compra como pagada.',
      'CXP_HAS_PAYMENTS',
    );
  }
  if (
    saldoPendiente > 0.01 ||
    montoPagado + 0.01 < montoDeuda
  ) {
    throw new ActionError(
      'Registre el pago desde Contabilidad antes de marcar la compra como pagada.',
      'PAYMENT_REQUIRED',
    );
  }
}

/**
 * @description Reconcilia entidades contables al cambiar formaPago de una compra.
 */
async function reconcileFormaPago(
  tx: any,
  compra: Awaited<ReturnType<typeof prisma.compraDocumento.findFirst>> & { cuentaPorPagar: any },
  nuevaFormaPago: string,
): Promise<void> {
  const oldFormaPago = compra.formaPago;

  if (oldFormaPago === FORMA_PAGO_ANTICIPO_PAGO || nuevaFormaPago === FORMA_PAGO_ANTICIPO_PAGO) {
    throw new ActionError(
      'No se puede cambiar desde/hacia ANTICIPO_PAGO porque la reconciliación de anticipos no está implementada. Anule la compra y cree una nueva.',
      'ANTICIPO_RECONCILIATION_NOT_IMPLEMENTED',
    );
  }

  if (oldFormaPago === 'PAGO_PARCIAL' && nuevaFormaPago === 'PAGO_COMPLETO') {
    validarCompraLiquidada(compra);
  }

  if (oldFormaPago === 'PAGO_COMPLETO' && nuevaFormaPago === 'PAGO_PARCIAL') {
    if (compra.cuentaPorPagarId) {
      const cxp = compra.cuentaPorPagar;
      if (!cxp) {
        throw new ActionError('La cuenta por pagar vinculada no existe', 'DATA_INCONSISTENCY');
      }
      if (Number(cxp.montoPagado ?? 0) > 0 || Number(cxp.saldoPendiente) < Number(cxp.montoDeuda)) {
        throw new ActionError(
          'No se puede cambiar la compra porque su pago ya tiene conciliaciones registradas.',
          'CXP_HAS_PAYMENTS',
        );
      }
      throw new ActionError(
        'La compra ya tiene cuenta por pagar asociada pero la forma de pago es PAGO_COMPLETO. Inconsistencia de datos.',
        'DATA_INCONSISTENCY',
      );
    }

    const cxp = await tx.cuentaPorPagar.create({
      data: {
        tenantId: compra.tenantId,
        numeroFactura: compra.numeroFactura || '',
        gastoCompraId: compra.gastoCompraId || undefined,
        montoDeuda: compra.total,
        saldoPendiente: compra.total,
        moneda: compra.moneda ?? 'CUP',
        estado: 'PENDIENTE',
        tipo: 'compra',
        proveedorId: compra.proveedorId,
      },
    });

    await tx.compraDocumento.update({
      where: { compraDocumentoId: compra.compraDocumentoId },
      data: { cuentaPorPagarId: cxp.cuentaPorPagarId },
    });
  }
}

export const deleteCompraProductoAction = withAction(async (id: string, user: AuthenticatedUser) => {
  const tenantId = requireTenant(user);
  const compra = await prisma.compraDocumento.findFirst({
    where: { compraDocumentoId: id, tenantId, deletedAt: null },
    include: {
      cuentaPorPagar: true,
      items: { select: { compraDocumentoItemId: true } },
    },
  });
  if (!compra) throw new ActionError('Compra no encontrada', 'NOT_FOUND');
  if (compra.gastoCompraId) {
    throw new ActionError(
      'No se puede eliminar la compra porque tiene gasto contable asociado. Revierta el gasto desde Contabilidad primero.',
      'HAS_IMPACT'
    );
  }

  if (compra.cuentaPorPagarId) {
    throw new ActionError(
      'No se puede eliminar la compra porque tiene cuenta por pagar asociada. Revierta la cuenta desde Contabilidad primero.',
      'HAS_IMPACT'
    );
  }

  const anticipoMovimiento = await prisma.anticipoMovimiento.findFirst({
    where: {
      documentoDestinoId: id,
      contexto: 'COMPRA_PRODUCTO',
      anticipo: { tenantId },
    },
  });

  if (anticipoMovimiento) {
    throw new ActionError(
      'No se puede eliminar la compra porque tiene anticipo aplicado. Revierta el anticipo primero.',
      'HAS_IMPACT'
    );
  }

  if ((compra.items?.length ?? 0) > 0 && compra.estado !== 'ANULADA') {
    throw new ActionError(
      'No se puede eliminar la compra porque ya impactó inventario. Use una anulación o reversión en lugar de borrar.',
      'HAS_INVENTORY_IMPACT'
    );
  }

  const activePurchase = { compraDocumentoId: id, tenantId, deletedAt: null };
  const deleted = await prisma.compraDocumento.updateMany({
    where: {
      ...activePurchase,
      // No invalidar la procedencia de ventas ya contabilizadas o revertibles.
      items: { none: { OR: [
        { allocations: { some: { tenantId } } },
        { receiptInvoiceAllocations: { some: { tenantId, purchaseAllocations: { some: { tenantId } } } } },
      ] } },
    },
    data: { deletedAt: new Date() },
  });

  if (deleted.count !== 1) {
    if (await prisma.compraDocumento.findFirst({
      where: activePurchase, select: { compraDocumentoId: true },
    })) {
      throw new ActionError('No se puede eliminar una compra que respalda la procedencia FIFO de una venta.', 'HAS_FIFO_HISTORY');
    }
    throw new ActionError('La compra ya fue eliminada', 'VALIDATION_ERROR');
  }

  revalidatePath('/busy/compras-productos');
  return { id, eliminado: true };
});

const anularCompraSchema = z.object({
  id: z.string().min(1),
  motivo: z.string().max(500).optional(),
});

/**
 * @description Anula una compra de productos: revierte stock y kardex (las
 * ligadas a orden de compra no, su stock lo movió la recepción), elimina la
 * CxP sin pagos, deja el gasto como borrado lógico y marca el documento como
 * ANULADA. Las anuladas no alimentan FIFO ni el pendiente de facturar por OC.
 *
 * Limitación documentada: el precios de costo ponderado del producto no se
 * recalcula hacia atrás (el kardex registra la reversa con el costo original).
 *
 * @param {{ id: string; motivo?: string }} input - Compra a anular y motivo opcional.
 * @returns {{ id: string; estado: 'ANULADA' }} Documento anulado.
 */
export const anularCompraProductoAction = withAction(async (input: { id: string; motivo?: string }, user: AuthenticatedUser) => {
  const parsed = anularCompraSchema.parse(input);
  const tenantId = requireTenant(user);

  const compra = await prisma.compraDocumento.findFirst({
    where: { compraDocumentoId: parsed.id, tenantId, deletedAt: null },
    include: {
      items: {
        include: { producto: { select: { id: true, almacenId: true, nombre: true } } },
      },
      cuentaPorPagar: {
        include: {
          pagos: { select: { pagoCuentaPorPagarId: true } },
          reconciliaciones: { select: { reconciliacionId: true } },
        },
      },
      gastoCompra: { include: { reconciliaciones: { select: { reconciliacionId: true } } } },
    },
  });
  if (!compra) throw new ActionError('Compra no encontrada', 'NOT_FOUND');
  if (compra.estado === 'ANULADA') {
    throw new ActionError('La compra ya está anulada', 'VALIDATION_ERROR');
  }

  const anticipoMovimiento = await prisma.anticipoMovimiento.findFirst({
    where: {
      documentoDestinoId: parsed.id,
      contexto: 'COMPRA_PRODUCTO',
      anticipo: { tenantId },
    },
  });
  if (anticipoMovimiento) {
    throw new ActionError(
      'No se puede anular la compra porque tiene anticipo aplicado. Revierta el anticipo primero.',
      'HAS_IMPACT'
    );
  }

  const resultado = await prisma.$transaction(async (tx: any) => {
    if (!compra.ordenCompraId) {
      await lockInventoryProducts(tx, tenantId, compra.items.map(item => item.productoId));
      if (await tx.purchaseAllocation.count({ where: { tenantId, loteId: null,
        compraDocumentoItemId: { in: compra.items.map(item => item.compraDocumentoItemId) } } })) {
        throw new ActionError('No se puede anular una compra con unidades consumidas por FIFO.', 'HAS_FIFO_HISTORY');
      }
    }
    // CAS: marcar ANULADA primero evita que dos anulaciones concurrentes
    // reviertan el stock dos veces.
    const marcada = await tx.compraDocumento.updateMany({
      where: { compraDocumentoId: compra.compraDocumentoId, tenantId, deletedAt: null, estado: { not: 'ANULADA' } },
      data: {
        estado: 'ANULADA',
        gastoCompraId: null,
        cuentaPorPagarId: null,
        updatedById: user.userId,
        ...(parsed.motivo
          ? { descripcion: `${compra.descripcion ? compra.descripcion + ' — ' : ''}Anulada: ${parsed.motivo}` }
          : {}),
      },
    });
    if (marcada.count !== 1) {
      throw new ActionError('La compra ya está anulada', 'VALIDATION_ERROR');
    }

    if (compra.ordenCompraId) {
      await recalcularAgregadosFacturadosDeOrden(tx, {
        tenantId,
        ordenId: compra.ordenCompraId,
      });
    }

    // Capa de contabilidad formal: el reconocimiento de la compra se anula con
    // su contraasiento si existe, aun con la emisión formal apagada.
    await reverseFormalEntries(tx, { tenantId, userId: user.userId }, [
      { tipo: 'compra_documento', id: compra.compraDocumentoId },
    ]);

    if (compra.cuentaPorPagar) {
      const cxp = compra.cuentaPorPagar;
      const tienePagos =
        cxp.pagos.length > 0 ||
        (cxp.reconciliaciones?.length ?? 0) > 0 ||
        Number(cxp.montoPagado ?? 0) > 0;
      if (tienePagos) {
        throw new ActionError(
          'No se puede anular la compra porque la cuenta por pagar tiene pagos registrados. Revierta los pagos desde Contabilidad primero.',
          'CXP_HAS_PAYMENTS'
        );
      }
      // Sin pagos la CxP es solo un pasivo pendiente: se elimina.
      await tx.cuentaPorPagar.delete({ where: { cuentaPorPagarId: cxp.cuentaPorPagarId } });
    }

    if (compra.gastoCompra) {
      if ((compra.gastoCompra.reconciliaciones?.length ?? 0) > 0) {
        throw new ActionError(
          'No se puede anular la compra porque el gasto está reconciliado. Revise la reconciliación primero.',
          'HAS_IMPACT'
        );
      }
      await tx.gastoCompra.update({
        where: { gastoCompraId: compra.gastoCompra.gastoCompraId },
        data: { deletedAt: new Date() },
      });
    }

    if (!compra.ordenCompraId) {
      // No borrar el lote: conserva el vínculo con la compra y deja de ofrecer saldo.
      const lotes = await tx.lote.findMany({
        where: { tenantId, compraItem: { compraDocumentoId: compra.compraDocumentoId } },
        select: { id: true, cantidadInicial: true },
        orderBy: { id: 'asc' },
      });
      for (const lote of lotes) {
        const retirado = await tx.lote.updateMany({
          where: {
            tenantId, id: lote.id, cantidadDisponible: lote.cantidadInicial,
            allocations: { none: {} },
          },
          data: { cantidadDisponible: 0 },
        });
        if (retirado.count !== 1) {
          throw new ActionError('No se puede anular una compra con lotes que ya tienen consumo.', 'LOTE_CON_CONSUMO');
        }
      }

      for (const [idx, item] of compra.items.entries()) {
        if (!item.producto?.almacenId) continue;
        await upsertStockUbicacion(tx, {
          tenantId,
          productoId: item.productoId,
          tipoUbicacion: 'almacen',
          ubicacionId: item.producto.almacenId,
          modo: 'increment',
          delta: -item.cantidad,
        });
        await registrarMovimiento(tx, {
          tenantId,
          productoId: item.productoId,
          tipoOrigen: 'AJUSTE',
          origenId: compra.compraDocumentoId,
          tipoUbicacion: 'almacen',
          ubicacionId: item.producto.almacenId,
          cantidad: -item.cantidad,
          costoUnitario: item.precioUnitario,
          secuencia: `ANULACION-ITEM-${idx}`,
          creadoPorId: user.userId,
        });
      }
    }

    return { id: compra.compraDocumentoId, estado: 'ANULADA' };
  });

  revalidatePath('/busy/compras-productos');
  return resultado;
});
