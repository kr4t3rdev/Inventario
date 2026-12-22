import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';

export const createValeSchema = z.object({
  concepto: z.string().min(1).max(200),
  observaciones: z.string().max(1000).optional(),
  items: z.array(
    z.object({
      productoId: z.string(),
      cantidad: z.number().int().positive(),
    })
  ).min(1),
});

export async function crearValeWorkflow(tenantId: string, userId: string, payload: z.infer<typeof createValeSchema>) {
  return prisma.$transaction(async (tx) => {
    // Validar disponibilidad dentro de la transacción para evitar race conditions
    const productosFaltantes: Array<{ productoId: string; productoNombre: string; requerido: number; disponible: number }> = [];
    const itemsValidados: Array<{
      productoId: string;
      cantidad: number;
      productoNombre: string;
      almacenId: string;
      precioCosto: number;
    }> = [];

    for (const item of payload.items) {
      const producto = await tx.producto.findFirst({
        where: { id: item.productoId, tenantId },
        select: { id: true, nombre: true, almacenId: true, precioCosto: true },
      });

      const almacen = producto?.almacenId
        ? await tx.almacen.findFirst({
            where: { almacenId: producto.almacenId, tenantId },
            select: { almacenId: true },
          })
        : null;

      const stockEnAlmacen = producto?.almacenId && almacen
        ? await tx.stockUbicacion.findFirst({
            where: {
              tenantId,
              productoId: item.productoId,
              tipoUbicacion: 'almacen',
              ubicacionId: producto.almacenId,
            },
            select: {
              productoId: true,
              cantidad: true,
              cantidadReservada: true,
              cantidadDisponible: true,
            },
          })
        : null;

      if (!producto || !producto.almacenId || !almacen || !stockEnAlmacen || stockEnAlmacen.cantidadDisponible < item.cantidad) {
        productosFaltantes.push({
          productoId: item.productoId,
          productoNombre: producto?.nombre || 'Desconocido',
          requerido: item.cantidad,
          disponible: stockEnAlmacen?.cantidadDisponible || 0,
        });
        continue;
      }

      itemsValidados.push({
        productoId: item.productoId,
        cantidad: item.cantidad,
        productoNombre: producto.nombre,
        almacenId: producto.almacenId,
        precioCosto: producto.precioCosto,
      });
    }

    if (productosFaltantes.length > 0) {
      throw Object.assign(new Error('Stock insuficiente.'), { productosFaltantes, statusCode: 400 });
    }

    // Crear el vale
    const nuevoVale = await tx.valeSalida.create({
      data: {
        valeSalidaId: `vale_${uuid()}`,
        tenantId,
        concepto: payload.concepto,
        observaciones: payload.observaciones,
        estado: 'COMPLETADA',
        updatedAt: new Date(),
      },
    });

    // Crear los items y decrementar stock
    for (const item of itemsValidados) {
      const itemId = uuid();
      await tx.valeSalidaItem.create({
        data: {
          valeSalidaItemId: itemId,
          tenantId,
          valeSalidaId: nuevoVale.valeSalidaId,
          productoId: item.productoId,
          cantidad: item.cantidad,
          sourceTipoUbicacion: 'almacen',
          sourceUbicacionId: item.almacenId,
        },
      });

      const deltas: Array<{ hojaId: string; delta: number }> = [];
      await upsertStockUbicacion(tx, {
        tenantId,
        productoId: item.productoId,
        tipoUbicacion: 'almacen',
        ubicacionId: item.almacenId,
        modo: 'increment',
        delta: -item.cantidad,
        onDetalleDelta: (hojaId, delta) => deltas.push({ hojaId, delta }),
      });
      if (deltas.reduce((sum, d) => sum + d.delta, 0) !== -item.cantidad) {
        throw new ActionError('El detalle de la salida no coincide con el saldo.', 'STOCK_DETALLE_INCONSISTENTE');
      }
      for (const [index, { hojaId, delta }] of deltas.entries()) {
        await registrarMovimiento(tx, {
          tenantId, productoId: item.productoId, tipoOrigen: 'PRODUCCION',
          origenId: nuevoVale.valeSalidaId, tipoUbicacion: 'almacen', ubicacionId: item.almacenId,
          ubicacionHijaId: hojaId, cantidad: delta, costoUnitario: item.precioCosto,
          secuencia: `VALE-${itemId}-${index}`, creadoPorId: userId,
        });
      }
    }

    return tx.valeSalida.findFirst({
      where: { valeSalidaId: nuevoVale.valeSalidaId, tenantId },
      include: {
        ValeSalidaItem: {
          include: {
            Producto: {
              select: { id: true, nombre: true, precioCosto: true, stock: true },
            },
          },
        },
      },
    });
  });
}

export async function anularValeWorkflow(tenantId: string, userId: string, id: string) {
  const current = await prisma.valeSalida.findFirst({ where: { valeSalidaId: id, tenantId } });
  if (!current) throw new ActionError('Vale de salida no encontrado.', 'NOT_FOUND');
  if (String(current.estado).toLowerCase() === 'anulada') throw new ActionError('El vale ya está anulado.', 'VALIDATION_ERROR');

  const claimed = await prisma.$transaction(async (tx) => {
    const items = await tx.valeSalidaItem.findMany({
      where: { valeSalidaId: id },
      include: { Producto: { select: { id: true, tenantId: true } } },
    });
    if (!items.length) throw new ActionError('Vale sin líneas verificables.', 'VALIDATION_ERROR');
    const restorations: Array<{ productoId: string; tipoUbicacion: 'almacen'; ubicacionId: string; ubicacionHijaId: string; cantidad: number; costoUnitario: number; secuencia: string }> = [];
    for (const item of items) {
      if (
        item.tenantId !== tenantId || item.Producto?.tenantId !== tenantId ||
        item.sourceTipoUbicacion !== 'almacen' || !item.sourceUbicacionId
      ) {
        throw new ActionError('Vale de salida no encontrado.', 'NOT_FOUND');
      }
      const product = await tx.producto.findFirst({
        where: { id: item.productoId, tenantId },
        select: { id: true },
      });
      if (!product) {
        throw new ActionError('Vale de salida no encontrado.', 'NOT_FOUND');
      }
      const warehouse = await tx.almacen.findFirst({
        where: { almacenId: item.sourceUbicacionId, tenantId },
        select: { almacenId: true },
      });
      const stockLocation = warehouse ? await tx.stockUbicacion.findFirst({
        where: { tenantId, productoId: product.id, tipoUbicacion: item.sourceTipoUbicacion, ubicacionId: warehouse.almacenId },
        select: { id: true },
      }) : null;
      if (!warehouse || !stockLocation) throw new ActionError('Vale de salida no encontrado.', 'NOT_FOUND');
      const originals = await tx.stockMoveLine.findMany({
        where: { tenantId, tipoOrigen: 'PRODUCCION', origenId: id, productoId: product.id,
          tipoUbicacion: 'almacen', ubicacionId: warehouse.almacenId,
          secuencia: { startsWith: `VALE-${item.valeSalidaItemId}-` }, cantidad: { lt: 0 } },
        select: { costoUnitario: true, secuencia: true, cantidad: true, ubicacionHijaId: true },
      });
      if (originals.reduce((sum, m) => sum - m.cantidad, 0) !== item.cantidad) {
        throw new ActionError('Vale histórico sin salida Kardex verificable; requiere conciliación.', 'VALIDATION_ERROR');
      }
      for (const original of originals) {
        if (!original.ubicacionHijaId) throw new ActionError('Vale sin ubicación histórica verificable.', 'VALIDATION_ERROR');
        restorations.push({
          productoId: product.id, tipoUbicacion: item.sourceTipoUbicacion,
          ubicacionId: warehouse.almacenId, ubicacionHijaId: original.ubicacionHijaId,
          cantidad: -original.cantidad, costoUnitario: original.costoUnitario.toNumber(), secuencia: original.secuencia,
        });
      }
    }
    const result = await tx.valeSalida.updateMany({
      where: { valeSalidaId: id, tenantId, estado: current.estado },
      data: { estado: 'anulada', updatedAt: new Date() },
    });
    if (result.count !== 1) return false;
    for (const restoration of restorations) {
      await upsertStockUbicacion(tx, {
        tenantId, productoId: restoration.productoId, tipoUbicacion: restoration.tipoUbicacion,
        ubicacionId: restoration.ubicacionId, ubicacionHijaId: restoration.ubicacionHijaId, modo: 'increment', delta: restoration.cantidad,
      });
      await registrarMovimiento(tx, {
        tenantId, productoId: restoration.productoId, tipoOrigen: 'PRODUCCION',
        origenId: id, tipoUbicacion: 'almacen', ubicacionId: restoration.ubicacionId, ubicacionHijaId: restoration.ubicacionHijaId,
        cantidad: restoration.cantidad, costoUnitario: restoration.costoUnitario,
        secuencia: `REV-${restoration.secuencia}`, creadoPorId: userId,
      });
    }
    return true;
  });
  if (!claimed) throw new ActionError('El vale ya está anulado.', 'VALIDATION_ERROR');
  return { success: true, message: 'Vale anulado correctamente.' };
}
