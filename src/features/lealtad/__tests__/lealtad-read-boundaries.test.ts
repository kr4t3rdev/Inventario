import { beforeEach, describe, expect, it, vi } from 'vitest';
const s = vi.hoisted(() => ({ user: vi.fn(), programa: vi.fn(), perfil: vi.fn(),
  cliente: vi.fn(), historial: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: s.user }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  programaLealtad: { findFirst: s.programa }, clienteLealtad: { findFirst: s.perfil },
  cliente: { findFirst: s.cliente }, historialPuntos: { findMany: s.historial },
} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/ventas/services/lealtad-integration', () => ({ acumularPuntosPorCompraVenta: vi.fn() }));
import { getClienteLealtadAction, getHistorialPuntosAction, getProgramaLealtadAction } from '../actions';

beforeEach(() => {
  vi.clearAllMocks();
  s.user.mockResolvedValue({ userId: 'a', tenantId: 't1', role: 'regularUser',
    planFeatures: { 'lealtad-programa': true }, permissions: new Set() });
  s.programa.mockResolvedValue({ programaId: 'p1' });
  s.perfil.mockResolvedValue({ saldoPuntos: 100 });
  s.cliente.mockResolvedValue({ clienteId: 'c1' });
  s.historial.mockResolvedValue([]);
});

describe('lecturas del programa de lealtad', () => {
  it('elige el mismo programa activo que el escritor canónico', async () => {
    expect(await getProgramaLealtadAction()).toMatchObject({ success: true });
    expect(s.programa).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't1', activo: true }, orderBy: { programaId: 'asc' },
    }));
  });
  it('perfil requiere relaciones del mismo tenant, sin retornar programa ajeno', async () => {
    expect(await getClienteLealtadAction('c1')).toMatchObject({ success: true });
    expect(s.perfil).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't1', clienteId: 'c1', cliente: { tenantId: 't1' }, programa: { tenantId: 't1' } },
    }));
  });
  it.each([undefined, '', '  '])('rechaza identificador vacío: %s', async clienteId => {
    expect(await getClienteLealtadAction(clienteId)).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await getHistorialPuntosAction(clienteId)).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(s.perfil).not.toHaveBeenCalled();
    expect(s.cliente).not.toHaveBeenCalled();
    expect(s.historial).not.toHaveBeenCalled();
  });
  it('historial no consulta filas si el cliente no pertenece al tenant', async () => {
    s.cliente.mockResolvedValue(null);
    expect(await getHistorialPuntosAction('c1')).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(s.historial).not.toHaveBeenCalled();
  });
  it('limita referencias del historial a movimientos canónicos de venta, sin devolver la clave de idempotencia', async () => {
    s.historial.mockResolvedValue([
      { tipo: 'REVERSO_COMPRA', referenciaId: 'v1', puntos: -5 },
      { tipo: 'MANUAL', referenciaId: 'texto libre', puntos: 4 },
      { tipo: 'CASHBACK', referenciaId: 'uso-interno', puntos: 10 },
      { tipo: 'REVERSO_CASHBACK', referenciaId: 'uso-interno', puntos: -3 },
    ]);
    expect(await getHistorialPuntosAction('c1')).toMatchObject({ success: true, data: [
      { tipo: 'REVERSO_COMPRA', referenciaId: 'v1', puntos: -5 },
      { tipo: 'MANUAL', referenciaId: null, puntos: 4 },
      { tipo: 'CASHBACK', referenciaId: null, puntos: 10 },
      { tipo: 'REVERSO_CASHBACK', referenciaId: null, puntos: -3 },
    ] });
    expect(s.historial).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't1', clienteId: 'c1', programa: { tenantId: 't1' } },
      take: 50, select: { historialId: true, tipo: true, puntos: true, saldoAcumulado: true, createdAt: true, referenciaId: true },
    }));
  });
});
