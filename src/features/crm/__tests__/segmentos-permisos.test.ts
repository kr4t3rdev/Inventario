import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asignarSegmentoAction,
  createSegmentoAction,
  ejecutarSegmentacionAutoAction,
  getSegmentosAction,
  getSegmentosDeClienteAction,
} from '@/features/crm/actions';

const state = vi.hoisted(() => ({
  user: vi.fn(),
  crear: vi.fn(),
  listar: vi.fn(),
  buscarSegmento: vi.fn(),
  buscarCliente: vi.fn(),
  listarClientes: vi.fn(),
  listarAsignaciones: vi.fn(),
  asignar: vi.fn(),
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: state.user }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  segmentoCliente: { create: state.crear, findMany: state.listar, findFirst: state.buscarSegmento },
  cliente: { findFirst: state.buscarCliente, findMany: state.listarClientes },
  clienteSegmento: { findMany: state.listarAsignaciones, create: state.asignar },
} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const usuario = {
  userId: 'u1', tenantId: 't1', role: 'user', isActive: true,
  planFeatures: { 'crm-segmentacion': true }, permissions: new Set<string>(),
};
const operaciones = [
  ['crear', () => createSegmentoAction({ nombre: 'VIP', tipo: 'MANUAL', reglas: {} })],
  ['asignar', () => asignarSegmentoAction({ clienteId: 'c1', segmentoId: 's1' })],
  ['ejecutar', () => ejecutarSegmentacionAutoAction()],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  state.user.mockResolvedValue(usuario);
  state.listar.mockResolvedValue([]);
  state.listarAsignaciones.mockResolvedValue([]);
  state.listarClientes.mockResolvedValue([]);
  state.buscarSegmento.mockResolvedValue({ segmentoId: 's1' });
  state.buscarCliente.mockResolvedValue({ clienteId: 'c1' });
  state.crear.mockResolvedValue({ segmentoId: 's1' });
  state.asignar.mockResolvedValue({ id: 'a1' });
});

describe('permisos de segmentos CRM', () => {
  it('permite lecturas sin permiso de gestión', async () => {
    expect((await getSegmentosAction()).success).toBe(true);
    expect((await getSegmentosDeClienteAction('c1')).success).toBe(true);
  });

  it.each(operaciones)('rechaza %s antes de acceder a datos sin permiso', async (_, accion) => {
    expect(await accion()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(state.crear).not.toHaveBeenCalled();
    expect(state.listar).not.toHaveBeenCalled();
    expect(state.buscarSegmento).not.toHaveBeenCalled();
    expect(state.buscarCliente).not.toHaveBeenCalled();
    expect(state.listarClientes).not.toHaveBeenCalled();
    expect(state.asignar).not.toHaveBeenCalled();
  });

  it.each(operaciones)('permite %s con permiso de gestión', async (_, accion) => {
    state.user.mockResolvedValue({
      ...usuario, permissions: new Set(['operaciones.clientes.gestionar']),
    });
    expect(await accion()).toMatchObject({ success: true });
  });
});
