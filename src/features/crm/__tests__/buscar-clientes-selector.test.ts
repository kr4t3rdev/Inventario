import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buscarClientesSelectorAction } from '@/features/crm/actions';

const state = vi.hoisted(() => ({ user: vi.fn(), buscar: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: state.user }));
vi.mock('@/lib/prisma', () => ({ prisma: { cliente: { findMany: state.buscar } } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const usuario = {
  userId: 'u1', tenantId: 't1', role: 'user', isActive: true,
  planFeatures: { 'crm-segmentacion': true }, permissions: new Set<string>(),
};
beforeEach(() => {
  vi.clearAllMocks();
  state.user.mockResolvedValue(usuario);
  state.buscar.mockResolvedValue([{ clienteId: 'c1', nombre: 'Ana' }]);
});

describe('búsqueda para selector CRM', () => {
  it.each(['crm-segmentacion', 'crm-cdp'])('permite la función %s por separado', async (feature) => {
    state.user.mockResolvedValue({ ...usuario, planFeatures: { [feature]: true } });
    expect(await buscarClientesSelectorAction(' Ana ')).toMatchObject({ success: true });
    expect(state.buscar).toHaveBeenCalledWith({
      where: { tenantId: 't1', nombre: { contains: 'Ana', mode: 'insensitive' } },
      select: { clienteId: true, nombre: true },
      orderBy: [{ nombre: 'asc' }, { clienteId: 'asc' }],
      take: 20,
    });
  });

  it('rechaza planes sin las funciones antes de consultar', async () => {
    state.user.mockResolvedValue({ ...usuario, planFeatures: {} });
    expect(await buscarClientesSelectorAction('Ana')).toMatchObject({ success: false });
    expect(state.buscar).not.toHaveBeenCalled();
  });

  it.each(['', ' ', 'a', 'x'.repeat(101)])('rechaza texto inválido sin consultar', async (texto) => {
    expect(await buscarClientesSelectorAction(texto)).toMatchObject({ success: false });
    expect(state.buscar).not.toHaveBeenCalled();
  });

  it('exige un tenant activo', async () => {
    state.user.mockResolvedValue({ ...usuario, tenantId: null });
    expect(await buscarClientesSelectorAction('Ana')).toMatchObject({ success: false });
    expect(state.buscar).not.toHaveBeenCalled();
  });
});
