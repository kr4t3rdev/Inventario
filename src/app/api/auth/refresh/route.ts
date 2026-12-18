import { refreshSessionAction } from '@/features/auth/actions';
import { ActionError } from '@/lib/server-actions';

export const dynamic = 'force-dynamic';

/**
 * @description Route Handler wrapper para /api/auth/refresh.
 * Delega a refreshSessionAction Server Action.
 */
export async function POST() {
  try {
    await refreshSessionAction(undefined);
    return Response.json({ success: true });
  } catch (error: unknown) {
    console.error('Error en refresh route:', error);
    if (!(error instanceof ActionError)) {
      return Response.json({ error: 'Error interno del servidor' }, { status: 500 });
    }
    const status = error.code === 'USER_INACTIVE' || error.code === 'FORBIDDEN' ? 403 : 401;
    return Response.json(
      { error: error.message },
      { status },
    );
  }
}
