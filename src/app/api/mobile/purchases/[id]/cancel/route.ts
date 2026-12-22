import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { ActionError } from '@/lib/server-actions/types';
import { anularRestockAutorizado } from '@/features/productos/services/restock-reversal';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await authenticateUser(request as never);
  if ('status' in auth) return auth as Response;
  if (!auth.user.tenantId) return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    return successResponse(await anularRestockAutorizado({ id, motivo: body?.motivo }, auth.user));
  } catch (error) {
    if (error instanceof ActionError) {
      const status = error.code === 'NOT_FOUND' ? 404 : ['FORBIDDEN', 'TENANT_REQUIRED'].includes(error.code) ? 403 :
        error.code === 'VALIDATION_ERROR' ? 400 : 409;
      return errorResponse(error.message, status, error.code);
    }
    console.error('Error anulando reposición móvil:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
