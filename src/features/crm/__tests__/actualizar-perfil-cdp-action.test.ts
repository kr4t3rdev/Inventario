import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';

const state = vi.hoisted(() => ({ getCurrentUser: vi.fn(), tx: {
  $queryRaw: vi.fn(), cliente: { update: vi.fn() }, auditLog: { create: vi.fn() },
} }));
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn(fn => fn(state.tx)) } }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: state.getCurrentUser }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { actualizarPerfilCdpAction } from '../actions';
import { revalidatePath } from 'next/cache';

const user = { userId: 'u1', tenantId: 't1', role: 'regularUser', tenantRole: 'manager', isActive: true,
  planFeatures: { 'crm-cdp': true }, permissions: new Set(['operaciones.clientes.gestionar']) };
const input = { clienteId: 'c1', email: 'x@example.invalid' };
beforeEach(() => {
  vi.clearAllMocks();
  state.getCurrentUser.mockResolvedValue(user);
  state.tx.$queryRaw.mockResolvedValue([{ consentimientos: { marketing: true, analytics: false } }]);
  state.tx.cliente.update.mockResolvedValue({ clienteId: 'c1' });
  state.tx.auditLog.create.mockResolvedValue({ id: 'audit1' });
});

describe('actualizar perfil CDP aislado', () => {
  it.each([{ planFeatures: {}, code: 'FEATURE_NOT_AVAILABLE' }, { permissions: new Set(), code: 'FORBIDDEN' }])('rechaza sin feature o permiso', async ({ code, ...patch }) => {
    state.getCurrentUser.mockResolvedValue({ ...user, ...patch });
    expect(await actualizarPerfilCdpAction(input)).toMatchObject({ success: false, error: { code } });
    expect(state.tx.$queryRaw).not.toHaveBeenCalled();
  });
  it('rechaza tenant aportado y cliente inexistente en tenant autenticado', async () => {
    expect(await actualizarPerfilCdpAction({ ...input, tenantId: 'ajeno' } as never)).toMatchObject({ success: false });
    expect(state.tx.$queryRaw).not.toHaveBeenCalled();
    state.tx.$queryRaw.mockResolvedValue([]);
    expect(await actualizarPerfilCdpAction(input)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(state.tx.cliente.update).not.toHaveBeenCalled();
  });
  it('bloquea y modifica cliente scoped; sin consentimiento no audita', async () => {
    expect(await actualizarPerfilCdpAction(input)).toMatchObject({ success: true, data: { actualizado: true } });
    expect(state.tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['c1', 't1']);
    expect(state.tx.cliente.update).toHaveBeenCalledWith({ where: { clienteId: 'c1', tenantId: 't1' }, data: { email: 'x@example.invalid' } });
    expect(state.tx.auditLog.create).not.toHaveBeenCalled();
  });
  it('audita revocación null con actor, tenant y cliente dentro de la misma tx', async () => {
    expect(await actualizarPerfilCdpAction({ clienteId: 'c1', consentimientos: null })).toMatchObject({ success: true });
    expect(state.tx.cliente.update).toHaveBeenCalledWith({ where: { clienteId: 'c1', tenantId: 't1' }, data: { consentimientos: Prisma.DbNull } });
    expect(state.tx.auditLog.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ usuarioId: 'u1', entidadId: 'c1', entidad: 'CLIENTE', accion: 'UPDATE',
      detalles: { tipo: 'CDP_CONSENTIMIENTO', tenantId: 't1', cambios: [{ clave: 'marketing', antes: true, despues: false }] } }) });
  });
  it('no audita consentimiento igual y propaga una falla del audit sin revalidar', async () => {
    expect(await actualizarPerfilCdpAction({ clienteId: 'c1', consentimientos: { marketing: true } })).toMatchObject({ success: true });
    expect(state.tx.auditLog.create).not.toHaveBeenCalled();
    vi.mocked(revalidatePath).mockClear();
    state.tx.auditLog.create.mockRejectedValueOnce(new Error('audit indisponible'));
    expect(await actualizarPerfilCdpAction({ clienteId: 'c1', consentimientos: { marketing: false } })).toMatchObject({ success: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
