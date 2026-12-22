import { NextRequest, NextResponse } from 'next/server';
import { withAuthGet, withAuthPost, type AuthenticatedUser } from '@/lib/auth-middleware';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { ActionError } from '@/lib/server-actions/types';
import { prisma } from '@/lib/prisma';
import { createValeSchema, crearValeWorkflow } from '@/features/produccion/services/vale-salida-workflow';
import { z } from 'zod';

/**
 * @description Obtiene vales de salida con filtro opcional por concepto.
 * @param {NextRequest} request - Request HTTP con filtros opcionales.
 * @returns {Promise<NextResponse>} Vales encontrados.
 */
export const GET = withAuthGet(async (request: NextRequest, _ctx: any, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const searchParams = request.nextUrl.searchParams;
    const concepto = searchParams.get('concepto')?.trim();
    const estado = searchParams.get('estado')?.trim();

    const whereClause: any = { tenantId };

    if (concepto) {
      whereClause.concepto = {
        contains: concepto,
        mode: 'insensitive',
      };
    }

    if (estado) {
      whereClause.estado = estado;
    }

    const vales = await prisma.valeSalida.findMany({
      where: whereClause,
      include: {
        ValeSalidaItem: {
          include: {
            Producto: {
              select: {
                id: true,
                nombre: true,
                precioCosto: true,
                stock: true,
                tenantId: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    const safeVales = vales.filter((vale) =>
      vale.ValeSalidaItem.every((item) => item.tenantId === tenantId && item.Producto?.tenantId === tenantId)
    ).map((vale) => ({
      ...vale,
      ValeSalidaItem: vale.ValeSalidaItem.map(({ Producto, ...item }) => ({
        ...item,
        Producto: Producto ? (({ tenantId: _tenantId, ...product }) => product)(Producto) : null,
      })),
    }));
    return NextResponse.json(safeVales);
  } catch (error) {
    if (error instanceof ActionError) {
      return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : 400 });
    }
    console.error('Error al obtener vales de salida:', error);
    return NextResponse.json({ error: 'Error al obtener vales de salida.' }, { status: 500 });
  }
});

/**
 * @description Crea un nuevo vale de salida, decrementando el stock de los productos.
 * @param {NextRequest} request - Request HTTP con datos del vale.
 * @returns {Promise<NextResponse>} Vale creado.
 */
export const POST = withAuthPost(async (request: NextRequest, _ctx: any, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const body = await request.json();
    const payload = createValeSchema.parse(body);

    // Crear el vale y validar stock + decrementar de forma atómica en una sola transacción
    let vale;
    try {
      vale = await crearValeWorkflow(tenantId, user.userId, payload);
    } catch (txError: any) {
      if (txError?.statusCode === 400) {
        return NextResponse.json(
          { error: 'Stock insuficiente.', productosFaltantes: txError.productosFaltantes },
          { status: 400 }
        );
      }
      throw txError;
    }

    return NextResponse.json(vale, { status: 201 });
  } catch (error) {
    if (error instanceof ActionError) {
      return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : 400 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Datos inválidos para crear vale.', issues: error.issues },
        { status: 400 }
      );
    }

    console.error('Error al crear vale de salida:', error);
    return NextResponse.json({ error: 'Error al crear vale de salida.' }, { status: 500 });
  }
});
