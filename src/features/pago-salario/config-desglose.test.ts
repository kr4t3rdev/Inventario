import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { nominaConfig: { findUnique: vi.fn() } } }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import { getConfigDesglosePagoAction } from './actions-config-desglose';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const user = { userId: 'u', name: 'Test', email: 't@t.com', role: 'admin', isActive: true, tenantId: 't', tenantRole: 'manager' } as AuthenticatedUser;
describe('configuración para desglose de pago', () => {
  beforeEach(() => vi.clearAllMocks());
  it('obtiene solo parámetros del tenant y aplica defaults', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(user);
    vi.mocked(prisma.nominaConfig.findUnique).mockResolvedValue(null);
    const result = await getConfigDesglosePagoAction();
    expect(result.success && result.data).toEqual({ tarifaHoraExtra: 1.5, horasMensualesEstandar: 192, monedaPago: 'CUP' });
    expect(prisma.nominaConfig.findUnique).toHaveBeenCalledWith({ where: { tenantId: 't' }, select: { tarifaHoraExtra: true, horasMensualesEstandar: true, monedaPago: true } });
  });
  it('permite empleados sin la feature nómina con permiso de crear pago', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...user, role: 'regularUser', planFeatures: { empleados: true, nomina: false }, permissions: new Set(['rrhh.salarios.crear']) });
    vi.mocked(prisma.nominaConfig.findUnique).mockResolvedValue(null);
    expect((await getConfigDesglosePagoAction()).success).toBe(true);
  });
  it('rechaza usuarios sin permiso de crear pago', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...user, role: 'regularUser', planFeatures: { empleados: true }, permissions: new Set() });
    expect((await getConfigDesglosePagoAction()).success).toBe(false);
    expect(prisma.nominaConfig.findUnique).not.toHaveBeenCalled();
  });
  it('rechaza usuarios sin acceso a empleados aunque tengan nómina', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...user, role: 'regularUser', planFeatures: { empleados: false, nomina: true } });
    const result = await getConfigDesglosePagoAction();
    expect(result.success).toBe(false);
    expect(prisma.nominaConfig.findUnique).not.toHaveBeenCalled();
  });
});
