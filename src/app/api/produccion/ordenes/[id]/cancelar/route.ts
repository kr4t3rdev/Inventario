import { getMovimientosDeOrigen, revertirMovimientosDeOrigen } from '@/features/inventario/movimientos';
import { NextRequest, NextResponse } from 'next/server';
import { withAuthPost } from '@/lib/auth-middleware';
import { reclamarTransicionProduccion } from "@/features/produccion/services/orden-transicion";
import { prisma } from '@/lib/prisma';
import { PRODUCTION_STATES } from '@/lib/constants/production';
import { calcularCantidadRequeridaMaterial } from '@/lib/utils/produccion';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';

/**
 * @description Cancela una orden de producción, liberando los materiales reservados.
 * @param {NextRequest} request - Request HTTP.
 * @param {object} params - Parámetros de la ruta.
 * @returns {Promise<NextResponse>} Orden cancelada.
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
              RecetaIngrediente: {
                include: {
                  Producto: { select: { id: true, almacenId: true } },
                },
              },
            },
          },
        },
      });

      if (!orden) {
        return null;
      }

      const estadoOrden = orden.estado;
      if (estadoOrden === PRODUCTION_STATES.COMPLETADA || estadoOrden === PRODUCTION_STATES.CANCELADA ||
        !await reclamarTransicionProduccion(tx, id, tenantId, estadoOrden, 'CANCELADA')) {
        throw new Error('La orden ya no puede ser cancelada.');
      }

      if (estadoOrden === PRODUCTION_STATES.EN_PROCESO) {
        const origen = { tenantId, tipoOrigen: 'PRODUCCION' as const, origenId: id };
        const consumos = (await getMovimientosDeOrigen(tx, origen)).filter(mov => mov.secuencia.startsWith('ING-'));
        for (const mov of consumos) {
          await upsertStockUbicacion(tx, {
            productoId: mov.productoId, tipoUbicacion: mov.tipoUbicacion as 'almacen',
            ubicacionId: mov.ubicacionId, modo: 'increment', delta: -mov.cantidad,
          });
        }
        if (consumos.length) {
          await revertirMovimientosDeOrigen(tx, { ...origen, creadoPorId: userId });
        } else if (orden.cantidadSalidaAprobada == null) {
          for (const ingrediente of orden.Receta.RecetaIngrediente) {
            const cantidadReservada = calcularCantidadRequeridaMaterial(ingrediente, orden.cantidad);

            await tx.producto.update({
              where: { id: ingrediente.productoId },
              data: {
                stock: {
                  increment: cantidadReservada,
                },
              },
            });

            if (ingrediente.Producto?.almacenId) {
              await upsertStockUbicacion(tx, {
                productoId: ingrediente.productoId,
                tipoUbicacion: 'almacen',
                ubicacionId: ingrediente.Producto.almacenId,
                modo: 'increment',
                delta: cantidadReservada,
              });
            }
          }
        }
      }

      const ordenActualizadaInterna = await tx.ordenProduccion.update({
        where: { ordenProduccionId: id },
        data: {
          estado: PRODUCTION_STATES.CANCELADA,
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

      await tx.ordenProduccionHistorial.create({
        data: {
          ordenProduccionId: id,
          tenantId: orden.tenantId,
          estadoAnterior: orden.estado,
          estadoNuevo: PRODUCTION_STATES.CANCELADA,
          observaciones: body.observaciones || 'Orden cancelada',
          usuarioId: userId,
        },
      });

      return ordenActualizadaInterna;
    });

    if (!ordenActualizada) {
      return NextResponse.json({ error: 'Orden de producción no encontrada.' }, { status: 404 });
    }

    return NextResponse.json(ordenActualizada);
  } catch (error) {
    if (error instanceof Error && error.message === 'La orden ya no puede ser cancelada.') {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error('Error al cancelar orden de producción:', error);
    return NextResponse.json({ error: 'Error al cancelar orden de producción.' }, { status: 500 });
  }
});
