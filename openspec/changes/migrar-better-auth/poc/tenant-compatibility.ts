import type { PrismaClient } from '@prisma/client';

export interface SessionTenantContext {
  tenantId: string;
  tenantRole: string;
}

/**
 * @description Resuelve el tenant solicitado solo desde una sesión vigente y su membresía activa.
 * @param {PrismaClient} prisma - Cliente conectado a la base aislada de la PoC.
 * @param {string} sessionToken - Token de sesión emitido por Better Auth.
 * @param {string} requestedTenantId - Tenant solicitado por el cliente.
 * @returns {Promise<SessionTenantContext | null>} Contexto válido o null si se deniega.
 */
export async function resolveSessionTenant(
  prisma: PrismaClient,
  sessionToken: string,
  requestedTenantId: string,
): Promise<SessionTenantContext | null> {
  const session = await prisma.session.findUnique({
    where: { token: sessionToken },
    select: { userId: true, expiresAt: true },
  });
  if (!session || session.expiresAt <= new Date()) return null;

  return prisma.tenantMembership.findFirst({
    where: {
      userId: session.userId,
      tenantId: requestedTenantId,
      isActive: true,
    },
    select: { tenantId: true, tenantRole: true },
  });
}
