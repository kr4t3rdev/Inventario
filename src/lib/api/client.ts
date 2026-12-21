import 'server-only';

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { ServerActionError } from './errors';

export interface AuthenticatedContext {
  userId: string;
  tenantId?: string;
  tenantRole?: string;
}

/**
 * @description Obtiene el usuario y tenant desde la sesión validada en servidor.
 * @returns {Promise<AuthenticatedContext>} Contexto autenticado y tenant activo.
 * @throws {ServerActionError} Si la sesión no es válida o fue revocada.
 */
export async function getAuthenticatedContext(): Promise<AuthenticatedContext> {
  const user = await getCurrentUser();
  if (!user) {
    throw new ServerActionError('getAuthenticatedContext', 'UNKNOWN', 401, 'No autenticado');
  }

  return {
    userId: user.userId,
    ...(user.tenantId && { tenantId: user.tenantId }),
    ...(user.tenantRole && { tenantRole: user.tenantRole }),
  };
}
