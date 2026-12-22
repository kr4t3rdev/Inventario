import { NextRequest, NextResponse } from 'next/server';
import { withAuthGet, withAuth, type AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { z } from 'zod';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { anularValeWorkflow } from '@/features/produccion/services/vale-salida-workflow';
import { ActionError } from '@/lib/server-actions/types';

const updateValeSchema = z.object({
  concepto: z.string().min(1).max(200).optional(),
  observaciones: z.string().max(1000).optional().nullable(),
});

const valeInclude = {
  ValeSalidaItem: {
    include: { Producto: { select: { id: true, nombre: true, precioCosto: true, stock: true, tenantId: true } } },
  },
};

const valePatchInclude = {
  ValeSalidaItem: {
    include: { Producto: { select: { id: true, nombre: true, tenantId: true } } },
  },
};

function safeValeResponse<T extends { ValeSalidaItem: Array<{ tenantId: string; Producto: { tenantId: string } | null }> }>(vale: T, tenantId: string) {
  if (vale.ValeSalidaItem.some((item) => item.tenantId !== tenantId || item.Producto?.tenantId !== tenantId)) return null;
  return {
    ...vale,
    ValeSalidaItem: vale.ValeSalidaItem.map(({ Producto, ...item }) => ({
      ...item,
      Producto: Producto ? (({ tenantId: _tenantId, ...product }) => product)(Producto) : null,
    })),
  };
}

/** @description Obtiene un vale dentro del tenant autenticado. */
export const GET = withAuthGet(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const { id } = await params;
    const vale = await prisma.valeSalida.findFirst({
      where: { valeSalidaId: id, tenantId },
      include: valeInclude,
    });
    if (!vale) return NextResponse.json({ error: 'Vale de salida no encontrado.' }, { status: 404 });
    const safe = safeValeResponse(vale, tenantId);
    if (!safe) return NextResponse.json({ error: 'Vale de salida no encontrado.' }, { status: 404 });
    return NextResponse.json(safe);
  } catch (error) {
    if (error instanceof ActionError) return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : 400 });
    console.error('Error al obtener vale de salida:', error);
    return NextResponse.json({ error: 'Error al obtener vale de salida.' }, { status: 500 });
  }
});

/** @description Actualiza los campos editables de un vale pendiente del tenant. */
export const PATCH = withAuth(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const { id } = await params;
    const payload = updateValeSchema.parse(await request.json());
    const current = await prisma.valeSalida.findFirst({
      where: { valeSalidaId: id, tenantId },
      include: valePatchInclude,
    });
    if (!current) return NextResponse.json({ error: 'Vale de salida no encontrado.' }, { status: 404 });
    if (current.estado !== 'pendiente') return NextResponse.json({ error: 'Solo se pueden modificar vales pendientes.' }, { status: 400 });
    if (!safeValeResponse(current, tenantId)) {
      return NextResponse.json({ error: 'Vale de salida no encontrado.' }, { status: 404 });
    }
    const updated = await prisma.valeSalida.updateMany({
      where: { valeSalidaId: id, tenantId, estado: 'pendiente' },
      data: payload,
    });
    if (updated.count !== 1) return NextResponse.json({ error: 'Solo se pueden modificar vales pendientes.' }, { status: 400 });
    const vale = await prisma.valeSalida.findFirst({
      where: { valeSalidaId: id, tenantId },
      include: valePatchInclude,
    });
    const safe = vale ? safeValeResponse(vale, tenantId) : null;
    if (!safe) return NextResponse.json({ error: 'Vale de salida no encontrado.' }, { status: 404 });
    return NextResponse.json(safe);
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: 'Datos inválidos para actualizar vale.', issues: error.issues }, { status: 400 });
    if (error instanceof ActionError) return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : 400 });
    console.error('Error al actualizar vale de salida:', error);
    return NextResponse.json({ error: 'Error al actualizar vale de salida.' }, { status: 500 });
  }
});

/** @description Anula el vale y restaura su stock una sola vez. */
export const DELETE = withAuth(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const { id } = await params;
    const result = await anularValeWorkflow(tenantId, user.userId, id);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ActionError) {
      const status = error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }
    console.error('Error al anular vale de salida:', error);
    return NextResponse.json({ error: 'Error al anular vale de salida.' }, { status: 500 });
  }
});
