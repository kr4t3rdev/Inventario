'use server';

import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';

import { registrarMovimiento } from '@/features/inventario/movimientos';
import { crearLoteDesdeEntrada, deriveLoteCodigo } from '@/features/inventario/lotes';
import { resolverReglaPutaway } from '@/features/inventario/services/putaway';
import { resolverPrecioProveedor } from '@/features/vendors/pricelist';
import { prisma } from '@/lib/prisma';
import { ActionError, withAction } from '@/lib/server-actions';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { hasFeature, requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import {
  createOrdenCompraSchema,
  registrarRecepcionSchema,
  type CreateOrdenCompraInput,
  type RegistrarRecepcionInput,
} from './schemas-oc';

const ORDEN_INCLUDE = {
  proveedor: { select: { vendorId: true, nombre: true } },
  items: {
    include: {
      producto: { select: { id: true, nombre: true, almacenId: true } },
    },
  },
  recepciones: { include: { items: true }, orderBy: { fecha: 'desc' as const } },
} as const;

interface OrdenesCompraQuery {
  estado?: string;
  page?: number;
  limit?: number;
}

interface OrdenCompraItemRecepcion {
  id: string;
  productoId: string;
  cantidadPedida: number;
  cantidadRecibida: number;
  precioUnitario: number;
  producto: { id: string; almacenId: string; categoriaId: string };
}

/**
 * @description Lista las órdenes y agrega cantidades ya facturadas por producto.
 * @param {string} tenantId - Tenant dueño de las órdenes.
 * @param {OrdenesCompraQuery} input - Filtros y paginación.
 * @returns {Promise<unknown>} Resultado paginado enriquecido.
 */
async function listarOrdenesCompra(tenantId: string, input: OrdenesCompraQuery = {}) {
  const page = Math.max(1, input.page ?? 1);
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const where: Record<string, unknown> = { tenantId };
  if (input.estado) where.estado = input.estado;

  const [orders, total] = await Promise.all([
    prisma.ordenCompra.findMany({
      where,
      include: ORDEN_INCLUDE,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.ordenCompra.count({ where }),
  ]);
  const orderIds = orders.map((order) => order.id);
  const facturas = orderIds.length === 0
    ? []
    : await prisma.compraDocumento.findMany({
        where: { tenantId, ordenCompraId: { in: orderIds }, deletedAt: null, estado: { not: 'ANULADA' } },
        select: {
          ordenCompraId: true,
          items: { select: { productoId: true, cantidad: true } },
        },
      });
  const facturado = new Map<string, Record<string, number>>();
  for (const factura of facturas) {
    if (!factura.ordenCompraId) continue;
    const porProducto = facturado.get(factura.ordenCompraId) ?? {};
    for (const item of factura.items) {
      porProducto[item.productoId] = (porProducto[item.productoId] ?? 0) + item.cantidad;
    }
    facturado.set(factura.ordenCompraId, porProducto);
  }

  return {
    items: orders.map((order) => ({
      ...order,
      facturadoPorProducto: facturado.get(order.id) ?? {},
    })),
    total,
    page,
    limit,
  };
}

/**
 * @description Lista órdenes de compra del tenant con sus líneas y recepciones.
 * @param {{ estado?: string; page?: number; limit?: number }} input - Filtros y paginación.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Órdenes paginadas.
 */
export const getOrdenesCompraAction = withAction(
  async (
    input: { estado?: string; page?: number; limit?: number } = {},
    user: AuthenticatedUser,
  ) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'ordenes-compra', 'órdenes de compra');
    return listarOrdenesCompra(tenantId, input);
  },
);

/**
 * @description Lista órdenes desde la pantalla de recepciones usando su feature.
 * @param {OrdenesCompraQuery} input - Filtros y paginación.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Órdenes disponibles para recepción.
 */
export const getOrdenesParaRecepcionAction = withAction(
  async (input: OrdenesCompraQuery = {}, user: AuthenticatedUser) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'recepciones', 'recepciones de compra');
    return listarOrdenesCompra(tenantId, input);
  },
);

/**
 * @description Crea una orden de compra en estado BORRADOR y calcula su total.
 * @param {CreateOrdenCompraInput} input - Proveedor y líneas solicitadas.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Orden creada.
 */
export const createOrdenCompraAction = withAction(
  async (input: CreateOrdenCompraInput, user: AuthenticatedUser) => {
    const parsed = createOrdenCompraSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'ordenes-compra', 'crear órdenes de compra');

    const proveedor = await prisma.vendor.findFirst({
      where: { vendorId: parsed.proveedorId, tenantId },
      select: { vendorId: true },
    });
    if (!proveedor) throw new ActionError('Proveedor no encontrado', 'NOT_FOUND');

    for (const item of parsed.items) {
      const producto = await prisma.producto.findFirst({
        where: { id: item.productoId, tenantId },
        select: { id: true },
      });
      if (!producto) {
        throw new ActionError(`Producto ${item.productoId} no encontrado`, 'NOT_FOUND');
      }
    }

    const itemsConPrecio = await Promise.all(parsed.items.map(async (item) => ({
      ...item,
      precioUnitario: item.precioUnitario ?? await resolverPrecioProveedor(prisma, {
        tenantId,
        proveedorId: parsed.proveedorId,
        productoId: item.productoId,
      }),
    })));
    if (itemsConPrecio.some((item) => item.precioUnitario == null)) {
      throw new ActionError(
        'Indique el precio de cada producto o registre un precio para el proveedor',
        'PRICE_REQUIRED',
      );
    }
    const itemsValidados = itemsConPrecio as Array<{
      productoId: string;
      cantidadPedida: number;
      precioUnitario: number;
    }>;
    const total = itemsValidados.reduce(
      (sum, item) => sum + item.cantidadPedida * item.precioUnitario,
      0,
    );
    const orden = await prisma.$transaction(async (tx) => {
      const created = await tx.ordenCompra.create({
        data: {
          tenantId,
          proveedorId: parsed.proveedorId,
          estado: 'BORRADOR',
          total,
        },
      });
      for (const item of itemsValidados) {
        await tx.ordenCompraItem.create({
          data: {
            tenantId,
            ordenId: created.id,
            productoId: item.productoId,
            cantidadPedida: item.cantidadPedida,
            precioUnitario: item.precioUnitario,
          },
        });
      }
      return tx.ordenCompra.findUnique({
        where: { tenantId_id: { tenantId, id: created.id } },
        include: ORDEN_INCLUDE,
      });
    });

    revalidatePath('/busy/compras/ordenes');
    return orden;
  },
);

/**
 * @description Confirma una OC con al menos una línea para habilitar recepciones.
 * @param {string} ordenId - Identificador de la orden.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Orden confirmada.
 */
export const confirmarOrdenCompraAction = withAction(
  async (ordenId: string, user: AuthenticatedUser) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'ordenes-compra', 'confirmar órdenes de compra');
    const orden = await prisma.ordenCompra.findFirst({
      where: { id: ordenId, tenantId },
      include: { items: true },
    });
    if (!orden) throw new ActionError('Orden de compra no encontrada', 'NOT_FOUND');
    if (orden.estado !== 'BORRADOR') {
      throw new ActionError('Solo se pueden confirmar órdenes en BORRADOR', 'ESTADO_INVALIDO');
    }
    if (orden.items.length === 0) {
      throw new ActionError('La orden debe incluir al menos una línea', 'SIN_LINEAS');
    }
    // Compare-and-set: evita que confirmaciones/cancelaciones concurrentes
    // se pisen entre sí; solo una transición puede ganar.
    const claimed = await prisma.ordenCompra.updateMany({
      where: { id: orden.id, tenantId, estado: 'BORRADOR' },
      data: { estado: 'CONFIRMADA' },
    });
    if (claimed.count === 0) {
      throw new ActionError('La orden ya no está en BORRADOR', 'ESTADO_INVALIDO');
    }
    const updated = await prisma.ordenCompra.findFirst({
      where: { id: orden.id, tenantId },
      include: ORDEN_INCLUDE,
    });
    revalidatePath('/busy/compras/ordenes');
    return updated;
  },
);

/**
 * @description Registra una recepción parcial o final, actualiza backorder,
 * stock materializado y kardex en una sola transacción.
 * @param {RegistrarRecepcionInput} input - Líneas y cantidades recibidas.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Recepción y nuevo estado de la OC.
 */
export const registrarRecepcionAction = withAction(
  async (input: RegistrarRecepcionInput, user: AuthenticatedUser) => {
    const parsed = registrarRecepcionSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'recepciones', 'recepciones de compra');
    const rastreaLotes = hasFeature(user, 'lotes-series');

    // El orden de envío no cambia la intención ni la secuencia del Kardex.
    const itemsOrdenados = [...parsed.items].sort((a, b) => a.ordenItemId.localeCompare(b.ordenItemId));
    const huellaSolicitud = createHash('sha256').update(JSON.stringify([
      parsed.ordenId,
      itemsOrdenados.map((item) => [
        item.ordenItemId, item.cantidad, item.codigoLote ?? null,
        item.fechaVencimiento?.toISOString() ?? null, item.ubicacionHijaId ?? null,
      ]),
    ])).digest('hex');

    async function recuperarRecepcion() {
      const existente = await prisma.recepcion.findFirst({
        where: { tenantId, claveIdempotencia: parsed.claveIdempotencia },
        include: { orden: true },
      });
      if (!existente) return null;
      // Sin huella histórica no podemos confirmar el contenido del reintento.
      if (existente.ordenId !== parsed.ordenId || existente.huellaSolicitud !== huellaSolicitud) {
        throw new ActionError(
          'La clave ya corresponde a otra recepción o no se puede verificar. Revisa el historial antes de volver a registrar.',
          'IDEMPOTENCY_CONFLICT',
        );
      }
      return { recepcion: existente, orden: existente.orden, estado: existente.orden.estado, yaRegistrada: true };
    }

    const existente = await recuperarRecepcion();
    if (existente) return existente;

    let result;
    try {
      result = await prisma.$transaction(async (tx: any) => {
      const orden = await tx.ordenCompra.findFirst({
        where: { id: parsed.ordenId, tenantId },
        include: {
          items: { include: { producto: { select: { id: true, almacenId: true, categoriaId: true } } } },
        },
      });
      if (!orden) throw new ActionError('Orden de compra no encontrada', 'NOT_FOUND');
      if (!['CONFIRMADA', 'PARCIAL'].includes(orden.estado)) {
        throw new ActionError(
          'Solo se pueden recibir órdenes confirmadas o parciales',
          'ESTADO_INVALIDO',
        );
      }

      const orderItems = new Map<string, OrdenCompraItemRecepcion>(
        orden.items.map((item: OrdenCompraItemRecepcion) => [item.id, item]),
      );
      const ubicacionPorLinea = new Map<string, string | undefined>();
      for (const inputItem of itemsOrdenados) {
        const orderItem = orderItems.get(inputItem.ordenItemId);
        if (!orderItem) throw new ActionError('Línea de orden no encontrada', 'NOT_FOUND');
        const pendiente = orderItem.cantidadPedida - orderItem.cantidadRecibida;
        if (inputItem.cantidad > pendiente) {
          throw new ActionError(
            `La recepción excede el pendiente (${pendiente})`,
            'RECEPCION_EXCEDENTE',
          );
        }
        const puedeUsarUbicaciones = hasFeature(user, 'ubicaciones-avanzadas');
        let ubicacionHijaId = inputItem.ubicacionHijaId;
        if (ubicacionHijaId) {
          requireFeature(user, 'ubicaciones-avanzadas', 'recibir en una ubicación específica');
        } else if (puedeUsarUbicaciones) {
          const reglas = (await tx.reglaPutaway.findMany({
            where: {
              tenantId,
              OR: [
                { productoId: orderItem.productoId },
                { categoriaId: orderItem.producto.categoriaId },
              ],
            },
            select: {
              id: true, tenantId: true, productoId: true, categoriaId: true, ubicacionId: true,
              ubicacion: {
                select: { id: true, nombre: true, almacenId: true, parentId: true, children: { select: { id: true } } },
              },
            },
          })) ?? [];
          const candidatas = reglas.filter((regla: { ubicacion: { almacenId: string; children: unknown[] } }) =>
            regla.ubicacion.almacenId === orderItem.producto.almacenId && regla.ubicacion.children.length === 0,
          );
          const sugerencia = resolverReglaPutaway({
            tenantId,
            productoId: orderItem.productoId,
            categoriaId: orderItem.producto.categoriaId,
          }, candidatas);
          ubicacionHijaId = candidatas.find((regla: { id: string }) => regla.id === sugerencia?.reglaId)?.ubicacionId;
        }
        if (ubicacionHijaId) {
          const hoja = await tx.ubicacion.findFirst({
            where: {
              id: ubicacionHijaId,
              tenantId,
              almacenId: orderItem.producto.almacenId,
              children: { none: {} },
            },
            select: { id: true },
          });
          if (!hoja) throw new ActionError('Ubicación de destino no válida', 'NOT_FOUND');
        }
        ubicacionPorLinea.set(inputItem.ordenItemId, ubicacionHijaId);
      }

      const recepcion = await tx.recepcion.create({
        data: {
          tenantId,
          ordenId: orden.id,
          creadoPorId: user.userId,
          claveIdempotencia: parsed.claveIdempotencia,
          huellaSolicitud,
        },
      });
      const recepcionItems = new Map<string, { id: string }>();
      for (const inputItem of itemsOrdenados) {
        const orderItem = orderItems.get(inputItem.ordenItemId);
        if (!orderItem) throw new ActionError('Línea de orden no encontrada', 'NOT_FOUND');
        const recepcionItem = await tx.recepcionItem.create({
          data: {
            tenantId,
            recepcionId: recepcion.id,
            ordenItemId: inputItem.ordenItemId,
            productoId: orderItem.productoId,
            cantidad: inputItem.cantidad,
          },
        });
        recepcionItems.set(inputItem.ordenItemId, recepcionItem);
      }

      // Los incrementos se serializan por lock de fila en PostgreSQL; tras
      // cada incremento se relee la línea dentro de la transacción y, si el
      // acumulado excede lo pedido, se revierte todo el lote.
      for (const [index, inputItem] of itemsOrdenados.entries()) {
        const orderItem = orderItems.get(inputItem.ordenItemId);
        if (!orderItem) throw new ActionError('Línea de orden no encontrada', 'NOT_FOUND');
        const producto = orderItem.producto;
        const ubicacionHijaId = ubicacionPorLinea.get(inputItem.ordenItemId);
        await tx.ordenCompraItem.update({
          where: { id: orderItem.id },
          data: { cantidadRecibida: { increment: inputItem.cantidad } },
        });
        const linea = await tx.ordenCompraItem.findFirst({
          where: { id: orderItem.id, tenantId },
          select: { cantidadPedida: true, cantidadRecibida: true },
        });
        if (!linea || linea.cantidadRecibida > linea.cantidadPedida) {
          throw new ActionError(
            `La recepción excede el pendiente (${orderItem.cantidadPedida - orderItem.cantidadRecibida})`,
            'RECEPCION_EXCEDENTE',
          );
        }
        await upsertStockUbicacion(tx, {
          tenantId,
          productoId: orderItem.productoId,
          tipoUbicacion: 'almacen',
          ubicacionId: producto.almacenId,
          ubicacionHijaId,
          modo: 'increment',
          delta: inputItem.cantidad,
        });
        await registrarMovimiento(tx, {
          tenantId,
          productoId: orderItem.productoId,
          tipoOrigen: 'COMPRA',
          origenId: recepcion.id,
          tipoUbicacion: 'almacen',
          ubicacionId: producto.almacenId,
          ubicacionHijaId,
          cantidad: inputItem.cantidad,
          costoUnitario: orderItem.precioUnitario,
          secuencia: `ITEM-${index}`,
          creadoPorId: user.userId,
        });
        if (rastreaLotes) {
          const recepcionItem = recepcionItems.get(inputItem.ordenItemId);
          if (!recepcionItem) {
            throw new ActionError('No se pudo identificar la línea recibida para crear el lote', 'LOTE_ORIGEN_REQUERIDO');
          }
          await crearLoteDesdeEntrada(tx, {
            tenantId,
            productoId: orderItem.productoId,
            cantidad: inputItem.cantidad,
            codigo: inputItem.codigoLote || deriveLoteCodigo({
              recepcionId: recepcion.id,
              fecha: recepcion.fecha ?? new Date(),
              linea: index,
            }),
            fechaVencimiento: inputItem.fechaVencimiento,
            recepcionItemId: recepcionItem.id,
          });
        }
      }

      // Serializar el cierre antes de releer todas las líneas. El cursor móvil
      // ya no serializa las recepciones como efecto secundario de escribir stock.
      const claimed = await tx.ordenCompra.updateMany({
        where: { id: orden.id, tenantId, estado: { in: ['CONFIRMADA', 'PARCIAL'] } },
        data: { updatedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new ActionError(
          'La orden cambió de estado mientras se registraba la recepción',
          'ESTADO_INVALIDO',
        );
      }
      const itemsFinales = await tx.ordenCompraItem.findMany({
        where: { ordenId: orden.id, tenantId },
        select: { cantidadPedida: true, cantidadRecibida: true },
      });
      const estado = itemsFinales.every(
        (item: { cantidadPedida: number; cantidadRecibida: number }) => item.cantidadRecibida >= item.cantidadPedida,
      ) ? 'RECIBIDA' : 'PARCIAL';
      const updated = await tx.ordenCompra.update({
        where: { tenantId_id: { id: orden.id, tenantId } },
        data: { estado },
      });
      return { recepcion, orden: updated, estado, yaRegistrada: false };
    });
    } catch (error: unknown) {
      // El ganador puede haber cerrado la orden antes de nuestra primera lectura.
      const code = (error as { code?: string })?.code;
      if (code === 'P2002' || code === 'ESTADO_INVALIDO' || code === 'RECEPCION_EXCEDENTE') {
        const recuperada = await recuperarRecepcion();
        if (recuperada) return recuperada;
      }
      throw error;
    }

    revalidatePath('/busy/compras/ordenes');
    revalidatePath('/busy/compras/recepciones');
    revalidatePath('/busy/inventario/kardex');
    return result;
  },
);

/**
 * @description Cancela una OC que aún conserva cantidades pendientes.
 * @param {string} ordenId - Identificador de la orden.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Orden cancelada.
 */
export const cancelarOrdenCompraAction = withAction(
  async (ordenId: string, user: AuthenticatedUser) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'ordenes-compra', 'cancelar órdenes de compra');
    const orden = await prisma.ordenCompra.findFirst({
      where: { id: ordenId, tenantId },
      include: { items: true },
    });
    if (!orden) throw new ActionError('Orden de compra no encontrada', 'NOT_FOUND');
    if (['RECIBIDA', 'CANCELADA'].includes(orden.estado)) {
      throw new ActionError('La orden ya no tiene cantidades pendientes', 'ESTADO_INVALIDO');
    }
    // Compare-and-set: solo gana si el estado sigue siendo uno cancelable.
    const claimed = await prisma.ordenCompra.updateMany({
      where: { id: orden.id, tenantId, estado: { in: ['BORRADOR', 'CONFIRMADA', 'PARCIAL'] } },
      data: { estado: 'CANCELADA' },
    });
    if (claimed.count === 0) {
      throw new ActionError('La orden ya no tiene cantidades pendientes', 'ESTADO_INVALIDO');
    }
    const updated = await prisma.ordenCompra.findFirst({
      where: { id: orden.id, tenantId },
      include: ORDEN_INCLUDE,
    });
    revalidatePath('/busy/compras/ordenes');
    return updated;
  },
);
