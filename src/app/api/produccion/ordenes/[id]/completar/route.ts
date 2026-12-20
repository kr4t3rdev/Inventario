import { NextRequest, NextResponse } from 'next/server';
import { withAuthPost } from '@/lib/auth-middleware';
import { reclamarTransicionProduccion } from "@/features/produccion/services/orden-transicion";
import { prisma } from '@/lib/prisma';
import { PRODUCTION_STATES } from '@/lib/constants/production';
import { calcularCantidadRequeridaMaterial } from '@/lib/utils/produccion';
import { getMovimientosDeOrigen, registrarMovimiento } from '@/features/inventario/movimientos';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';

/**
 * @description Completa una orden de producción, incrementando el stock del producto terminado
 * y creando un registro en ReconciliacionGasto para contabilidad.
 * @param {NextRequest} request - Request HTTP.
 * @param {object} params - Parámetros de la ruta.
 * @returns {Promise<NextResponse>} Orden completada.
 */
export const POST = withAuthPost(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }, user) => {
  try {
    const { id } = await params;
    const body = await request.json();
    if (!user?.tenantId) return NextResponse.json({ error: 'Empresa no seleccionada.' }, { status: 403 });
    const { tenantId, userId } = user;

    const ordenActualizada = await prisma.$transaction(async (tx) => {
      const orden = await tx.ordenProduccion.findUnique({
        where: { ordenProduccionId: id, tenantId },
        include: {
          Receta: {
            include: {
              Producto: true,
              RecetaIngrediente: true,
            },
          },
        },
      });

      if (!orden) {
        return null;
      }

      if (String(orden.estado) !== PRODUCTION_STATES.EN_PROCESO) {
        throw new Error('La orden no está en proceso.');
      }

      if (!await reclamarTransicionProduccion(tx, id, tenantId, 'EN_PROCESO', 'COMPLETADA')) {
        throw new Error('La orden no está en proceso.');
      }

      if (!orden.Receta.Producto) {
        throw new Error('Producto final no configurado para esta receta.');
      }

      const productoId = orden.Receta.productoId;
      if (!productoId) {
        throw new Error('Producto final no configurado para esta receta.');
      }

      const productoFinal = await tx.producto.findUnique({
        where: { id: productoId },
        select: { id: true, almacenId: true, stock: true },
      });

      if (!productoFinal) {
        throw new Error('Producto final no encontrado en catálogo.');
      }

      const consumos = (await getMovimientosDeOrigen(tx, { tenantId, tipoOrigen: 'PRODUCCION', origenId: id }))
        .filter(mov => mov.secuencia.startsWith('ING-'));
      let costoMateriales = consumos.reduce((total, mov) => total + Math.abs(mov.cantidad) * mov.costoUnitario, 0);
      // Órdenes anteriores al Kardex de aprobación conservan su cálculo histórico.
      if (!consumos.length && orden.cantidadSalidaAprobada == null) {
        for (const ingrediente of orden.Receta.RecetaIngrediente) {
          if (!ingrediente.productoId) continue;
          const producto = await tx.producto.findUnique({ where: { id: ingrediente.productoId, tenantId } });
          const cantidad = calcularCantidadRequeridaMaterial(ingrediente, orden.cantidad);
          costoMateriales += (producto?.precioCosto ?? 0) * cantidad;
        }
      }

      // 1. Incrementar stock del producto final
      const stockIncrementado = orden.cantidadSalidaAprobada ?? orden.cantidad * orden.Receta.rendimiento;
      await tx.producto.update({
        where: { id: productoId },
        data: {
          stock: { increment: stockIncrementado },
        },
      });

      // 1b. Sincronizar StockUbicacion para producto final
      if (productoFinal.almacenId) {
        await upsertStockUbicacion(tx, {
          productoId,
          tipoUbicacion: 'almacen',
          ubicacionId: productoFinal.almacenId,
          modo: 'increment',
          delta: stockIncrementado,
        });
        await registrarMovimiento(tx, {
          tenantId, productoId, tipoOrigen: 'PRODUCCION', origenId: id,
          tipoUbicacion: 'almacen', ubicacionId: productoFinal.almacenId, cantidad: stockIncrementado,
          costoUnitario: Math.round(costoMateriales / stockIncrementado), secuencia: 'PRODUCTO-0', creadoPorId: userId,
        });
      }

      // 2. Actualizar estado de la orden con los costos
      const orden_updated = await tx.ordenProduccion.update({
        where: { ordenProduccionId: id },
        data: {
          estado: PRODUCTION_STATES.COMPLETADA,
          costoMateriales,
          updatedAt: new Date(),
        },
        include: {
          Receta: {
            include: {
              Producto: {
                select: {
                  id: true,
                  nombre: true,
                },
              },
              RecetaIngrediente: {
                include: {
                  Producto: {
                    select: {
                      id: true,
                      nombre: true,
                      precioCosto: true,
                      stock: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      // 3. Crear historial de estado
      await tx.ordenProduccionHistorial.create({
        data: {
          ordenProduccionId: id,
          tenantId: orden.tenantId,
          estadoAnterior: PRODUCTION_STATES.EN_PROCESO,
          estadoNuevo: PRODUCTION_STATES.COMPLETADA,
          observaciones: `Producción completada. Costo de materiales: ${costoMateriales}. Stock incrementado: ${stockIncrementado}`,
          usuarioId: userId,
        },
      });

      if (costoMateriales > 0 && body.cuentaId) {
        const cuenta = await tx.cuentaBancaria.findFirst({ where: { cuentaId: body.cuentaId, tenantId } });
        if (!cuenta) throw new Error('Cuenta de producción no encontrada.');
        const tipo = await tx.tipoPago.findFirst({
          where: {
            tenantId, isActive: true,
            ...(body.tipoPagoId ? { tipoId: body.tipoPagoId } : { nombre: { equals: 'Efectivo', mode: 'insensitive' } }),
          },
          orderBy: { tipoId: 'asc' },
        });
        if (!tipo) throw new Error('Medio de pago de producción no encontrado.');
        const fecha = new Date();
        const periodo = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
        await tx.reconciliacionGasto.create({
          data: {
            tenantId, tipoGasto: 'produccion', referenciaId: id, cuentaId: cuenta.cuentaId,
            tipoPagoId: tipo.tipoId, monto: costoMateriales, moneda: 'CUP',
            descripcion: `Costo de producción - Orden completa (Cantidad: ${orden_updated.cantidad})`,
            periodo, reconciliadoPor: userId, estado: 'PENDIENTE',
          },
        });
      }

      return orden_updated;
    });

    if (!ordenActualizada) {
      return NextResponse.json({ error: 'Orden de producción no encontrada.' }, { status: 404 });
    }
    return NextResponse.json(ordenActualizada);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'La orden no está en proceso.') {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      if (
        error.message === 'Producto final no configurado para esta receta.' ||
        error.message === 'Producto final no encontrado en catálogo.' ||
        error.message === 'Cuenta de producción no encontrada.' ||
        error.message === 'Medio de pago de producción no encontrado.'
      ) {
        return NextResponse.json({ error: error.message }, { status: 404 });
      }
    }

    console.error('Error al completar orden de producción:', error);
    return NextResponse.json({ error: 'Error al completar orden de producción.' }, { status: 500 });
  }
});
