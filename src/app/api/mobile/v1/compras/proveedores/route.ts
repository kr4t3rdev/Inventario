import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { prisma } from '@/lib/prisma';

/**
 * @description Devuelve la lista mínima de proveedores para preparar compras sin conexión.
 * @param {Request} request - Solicitud móvil autenticada.
 * @returns {Promise<Response>} Identificador, nombre y código de cada proveedor de la empresa.
 */
export async function GET(request: Request) {
  const auth = await authenticateUser(request as never);
  if ('status' in auth) return auth as Response;
  const { tenantId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');

  try {
    const items = await prisma.vendor.findMany({
      where: { tenantId },
      select: { vendorId: true, nombre: true, vendorCode: true },
      orderBy: [{ nombre: 'asc' }, { vendorId: 'asc' }],
    });
    return successResponse({ items });
  } catch (error) {
    console.error('[compras/proveedores] No se pudo consultar el directorio', error);
    return errorResponse('No se pudo consultar el directorio', 500, 'INTERNAL_ERROR');
  }
}
