import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  user: vi.fn(), segmentos: vi.fn(), clientes: vi.fn(),
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: state.user }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  clienteSegmento: { findMany: state.segmentos }, cliente: { findMany: state.clientes },
} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { buscarDuplicadosAction, getSegmentosDeClienteAction } from '../actions';

const user = { userId: 'u1', tenantId: 't1', role: 'regularUser', tenantRole: 'dependiente',
  planFeatures: { 'crm-cdp': true, 'crm-segmentacion': true }, permissions: new Set() };
beforeEach(() => {
  vi.clearAllMocks();
  state.user.mockResolvedValue(user);
  state.segmentos.mockResolvedValue([{ id: 'a', segmento: { nombre: 'VIP' } }]);
  state.clientes.mockResolvedValue([
    { clienteId: 'a', nombre: 'Ada', email: 'a@example.invalid', telefono: '555123456', taxIdCliente: 'test' },
    { clienteId: 'b', nombre: 'Ada', email: 'a@example.invalid', telefono: '555123456', taxIdCliente: 'test' },
  ]);
});

describe('lecturas CRM sin permiso de escritura', () => {
  it('segmentos solo por cliente y relaciones del mismo tenant', async () => {
    expect(await getSegmentosDeClienteAction('c1')).toMatchObject({ success: true });
    expect(state.segmentos).toHaveBeenCalledWith({
      where: { tenantId: 't1', clienteId: 'c1', cliente: { tenantId: 't1' }, segmento: { tenantId: 't1' } },
      select: { id: true, segmento: { select: { nombre: true } } },
    });
  });
  it.each([undefined, '', '  '])('rechaza identificador vacío: %s', async clienteId => {
    expect(await getSegmentosDeClienteAction(clienteId)).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(state.segmentos).not.toHaveBeenCalled();
  });
  it('sin feature no consulta', async () => {
    state.user.mockResolvedValue({ ...user, planFeatures: {} });
    expect(await getSegmentosDeClienteAction('c1')).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(state.segmentos).not.toHaveBeenCalled();
  });
  it('duplicados devuelven solo identificadores, nombres y criterios, no datos privados de contacto', async () => {
    const result = await buscarDuplicadosAction();
    expect(result).toMatchObject({ success: true, data: [{
      clienteA: { clienteId: 'a', nombre: 'Ada' }, clienteB: { clienteId: 'b', nombre: 'Ada' },
    }] });
    expect(JSON.stringify(result)).not.toContain('a@example.invalid');
    expect(JSON.stringify(result)).not.toContain('555123456');
  });
});
