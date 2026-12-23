import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { ejecutarJobAnalyticsAction } from '../actions';
import { ejecutarJobAnalyticsManual } from '../jobs/analytics-manual-job';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('../jobs/analytics-manual-job');

const permiso = 'operaciones.analitica.ejecutar';
function autenticar(permissions: string[], feature = true) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: 'actor', tenantId: 'empresa-a', role: 'employee', tenantRole: 'custom',
    isActive: true, permissions: new Set(permissions), planFeatures: { 'cliente-analytics': feature },
  } as never);
}

describe('ejecución manual de analítica', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requiere permiso dedicado antes de iniciar el job', async () => {
    autenticar(['operaciones.clientes.gestionar']);
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(ejecutarJobAnalyticsManual).not.toHaveBeenCalled();
  });

  it('acepta el permiso concedido solo con el feature habilitado', async () => {
    autenticar([permiso], false);
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(ejecutarJobAnalyticsManual).not.toHaveBeenCalled();
    autenticar([permiso]);
    expect(await ejecutarJobAnalyticsAction()).toMatchObject({ success: true });
    expect(ejecutarJobAnalyticsManual).toHaveBeenCalledWith('empresa-a', 'actor');
  });
});
