import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { activeSessionAccess, ONBOARDING_SESSION_TENANT } from '@/lib/auth/session-scope';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';

interface ProtectedRouteIdentity {
  role: string;
  isActive: boolean;
  tenantId?: string;
  onboardingStatus?: string | null;
}

/**
 * @description Obtiene identidad para guards de layout, incluyendo sesiones mid-onboarding.
 * @returns {Promise<ProtectedRouteIdentity | null>} Identidad verificada o null.
 */
export async function getProtectedRouteIdentity(): Promise<ProtectedRouteIdentity | null> {
  const currentUser = await getCurrentUser();
  if (currentUser) return currentUser;

  const token = (await cookies()).get('auth_token')?.value;
  if (!token) return null;

  try {
    const status = 'awaiting_sales_agent_approval';
    const pendingSession = await prisma.session.findUnique({
      where: {
        ...activeSessionAccess(token),
        activeTenantId: ONBOARDING_SESSION_TENANT,
        user: { isActive: false, onboardingStatus: status },
      },
      select: { id: true },
    });
    // Esta identidad solo permite redirigir a onboarding, no acceso a módulos.
    return pendingSession ? { role: 'salesAgent', isActive: false, onboardingStatus: status } : null;
  } catch {
    return null;
  }
}
