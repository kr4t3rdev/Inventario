import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { guardAccountingWriteInTransaction } from '@/features/contabilidad/services/period-close-write-guard';
import { errorResponse, successResponse } from '@/lib/api-response';
import { authenticateUser } from '@/lib/auth-middleware';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { requireFeature, requirePermission } from '@/lib/services/tenant-scope';

export const dynamic = 'force-dynamic';
const expense = z.object({
  conceptoId: z.string().min(1).max(150),
  periodo: z.string().regex(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/),
  monto: z.number().int().positive().max(2_147_483_647),
  descripcion: z.string().trim().min(1).max(500),
  proveedor: z.string().trim().max(200),
  comprobante: z.string().trim().max(120),
}).strict();

/**
 * @description Descarga conceptos activos o registra un gasto pendiente de aprobación.
 * @param {NextRequest} request - Solicitud autenticada de la app móvil.
 * @returns {Promise<Response>} Catálogo o recibo persistente de la captura.
 */
async function captures(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { user } = auth;
  const { tenantId, userId } = user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  try {
    requirePermission(user, 'financiero.gastos.acceder', 'registrar gastos');
    requireFeature(user, 'gastos', 'registrar gastos');
    if (request.method === 'GET') {
      const concepts = await runWithTenantContext(tenantId, () => prisma.gastoConcepto.findMany({
        where: { tenantId, isActive: true },
        orderBy: [{ nombre: 'asc' }, { conceptoId: 'asc' }],
        select: { conceptoId: true, nombre: true },
      }));
      return successResponse({ items: concepts.map(c => ({ id: c.conceptoId, nombre: c.nombre })) });
    }
    const clave = z.string().uuid().parse(request.headers.get('Idempotency-Key')).toLowerCase();
    const parsed = expense.parse(await request.json().catch(() => null));
    const huella = createHash('sha256').update(JSON.stringify(parsed)).digest('hex');
    const receipt = await runWithTenantContext(tenantId, () => prisma.$transaction(async tx => {
      await acquireAccountingTenantLock(tx, tenantId);
      const key = { tenantId, userId, clave };
      const existing = await tx.gastoMovilRecibo.findUnique({
        where: { tenantId_userId_clave: key },
      });
      if (existing) {
        if (existing.huella !== huella) {
          throw new ActionError('Esta clave pertenece a otro gasto.', 'IDEMPOTENCIA_CONFLICTO');
        }
        return existing.gastoId;
      }
      await guardAccountingWriteInTransaction({
        client: tx, tenantId, actorId: userId,
        businessDate: new Date(`${parsed.periodo}-01T00:00:00.000Z`),
      });
      const concept = await tx.gastoConcepto.findFirst({
        where: { tenantId, conceptoId: parsed.conceptoId, isActive: true },
        select: { conceptoId: true },
      });
      if (!concept) throw new ActionError('El concepto ya no está disponible.', 'VALIDATION_ERROR');
      const gasto = await tx.gastosDE.create({
        data: {
          tenantId, conceptoId: concept.conceptoId, periodo: parsed.periodo,
          monto: parsed.monto, descripcion: parsed.descripcion, proveedor: parsed.proveedor,
          numeroFactura: parsed.comprobante || null, estado: 'PENDIENTE',
        },
        select: { gastosDEId: true },
      });
      await tx.gastoMovilRecibo.create({ data: { ...key, huella, gastoId: gasto.gastosDEId } });
      return gasto.gastosDEId;
    }));
    return successResponse({ id: receipt });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return errorResponse('Revisa los datos del gasto.', 422, 'VALIDATION_ERROR');
    }
    if (error instanceof ActionError) {
      const status = ['FORBIDDEN', 'FEATURE_NOT_AVAILABLE'].includes(error.code) ? 403 :
        error.code === 'IDEMPOTENCIA_CONFLICTO' ? 409 : 422;
      return errorResponse(error.message, status, error.code);
    }
    console.error('[expense-captures] Error al registrar gasto', error);
    return errorResponse('No se pudo verificar el gasto.', 500, 'INTERNAL_ERROR');
  }
}

export { captures as GET, captures as POST };
