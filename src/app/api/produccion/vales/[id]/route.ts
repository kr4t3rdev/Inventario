import { NextRequest, NextResponse } from 'next/server';
import { withAuthGet, withAuth, type AuthenticatedUser } from '@/lib/auth-middleware';
import { z } from 'zod';
import { requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { anularValeWorkflow } from '@/features/produccion/services/vale-salida-workflow';
import { ActionError } from '@/lib/server-actions/types';

import { consultarVale, editarVale } from '@/features/produccion/services/vale-salida-query';

/** @description Obtiene un vale dentro del tenant autenticado. */
export const GET = withAuthGet(async (_request: NextRequest, { params }: { params: Promise<{ id: string }> }, user: AuthenticatedUser) => {
  try {
    if (!user.tenantId) return NextResponse.json({ error: 'Sin contexto de tenant.' }, { status: 403 });
    const tenantId = requireTenant(user);
    requirePermission(user, 'produccion.vales.gestionar', 'gestionar vales de salida');
    const { id } = await params;
    return NextResponse.json(await consultarVale(tenantId, id));
  } catch (error) {
    if (error instanceof ActionError) return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404 : 400 });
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
    return NextResponse.json(await editarVale(tenantId, id, await request.json()));
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: 'Datos inválidos para actualizar vale.', issues: error.issues }, { status: 400 });
    if (error instanceof ActionError) return NextResponse.json({ error: error.message }, { status: error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404 : 400 });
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
