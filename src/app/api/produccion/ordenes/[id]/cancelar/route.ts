import { NextRequest, NextResponse } from 'next/server';
import { withAuthPost } from '@/lib/auth-middleware';
import { reclamarTransicionProduccion } from "@/features/produccion/services/orden-transicion";
import { prisma } from '@/lib/prisma';
import { PRODUCTION_STATES } from '@/lib/constants/production';
import { CONSUMO_PRODUCCION_NO_VERIFICABLE, revertirConsumosOrden } from '@/features/produccion/services/revertir-consumos-orden';
import { ActionError } from '@/lib/server-actions/types';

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
        select: { estado: true, cantidadSalidaAprobada: true },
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
        await revertirConsumosOrden(tx, { tenantId, id, userId, cantidadSalidaAprobada: orden.cantidadSalidaAprobada });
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
          tenantId,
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
    if (error instanceof ActionError && error.code === CONSUMO_PRODUCCION_NO_VERIFICABLE) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    if (error instanceof Error && error.message === 'La orden ya no puede ser cancelada.') {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error('Error al cancelar orden de producción:', error);
    return NextResponse.json({ error: 'Error al cancelar orden de producción.' }, { status: 500 });
  }
});
