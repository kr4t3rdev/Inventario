import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { db } = vi.hoisted(() => ({ db: {
  $queryRaw: vi.fn(), clienteLealtad: { findFirst: vi.fn(), update: vi.fn() },
  historialPuntos: { findFirst: vi.fn(), create: vi.fn() },
} }));
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn((fn) => fn(db)) } }));
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { addPuntosManualesAction, canjePuntosAction } from '../actions';

const perfil = { programaId: 'p1', saldoPuntos: 30, programa: { tenantId: 't1', puntosMinimos: 5, valorCanje: 100 } };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'u1', tenantId: 't1', role: 'admin' } as never);
  db.$queryRaw.mockResolvedValue([{ clienteId: 'c1' }]);
  db.clienteLealtad.findFirst.mockResolvedValue(perfil);
  db.historialPuntos.findFirst.mockResolvedValue(null);
});

const entradas = [
  { nombre: 'canje', ejecutar: () => canjePuntosAction({ clienteId: 'c1', puntos: 5, referenciaId: 'r1' }), saldo: 25 },
  { nombre: 'manual', ejecutar: () => addPuntosManualesAction({ clienteId: 'c1', puntos: 5, tipo: 'BONUS', referenciaId: 'r1' }), saldo: 35 },
];
describe('todos los movimientos comparten el lock del cliente del ledger', () => {
  it.each(entradas)('$nombre bloquea antes de leer el saldo y actualiza con scope', async ({ ejecutar, saldo }) => {
    expect(await ejecutar()).toMatchObject({ success: true });
    expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(['c1', 't1']);
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.clienteLealtad.findFirst.mock.invocationCallOrder[0]);
    expect(db.clienteLealtad.update).toHaveBeenCalledWith({ where: { clienteId: 'c1', tenantId: 't1' }, data: expect.objectContaining({ saldoPuntos: saldo }) });
    expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tenantId: 't1', saldoAcumulado: saldo }) });
  });
  it.each(entradas)('$nombre rechaza cliente ajeno antes de leer o escribir', async ({ ejecutar }) => {
    db.$queryRaw.mockResolvedValue([]);
    expect(await ejecutar()).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(db.clienteLealtad.findFirst).not.toHaveBeenCalled();
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
    expect(db.clienteLealtad.update).not.toHaveBeenCalled();
  });
});

describe('la licencia no concede permiso de mutar puntos', () => {
  it.each(entradas)('$nombre exige su permiso exacto antes de la transacción', async ({ nombre, ejecutar }) => {
    const permiso = nombre === 'canje' ? 'operaciones.lealtad.canjear' : 'operaciones.lealtad.ajustar';
    const otro = nombre === 'canje' ? 'operaciones.lealtad.ajustar' : 'operaciones.lealtad.canjear';
    const usuario = {
      userId: 'u1', tenantId: 't1', role: 'user', tenantRole: 'dependiente',
      planFeatures: { 'lealtad-programa': true },
    };
    for (const permissions of [new Set<string>(), new Set([otro])]) {
      vi.mocked(getCurrentUser).mockResolvedValue({ ...usuario, permissions } as never);
      expect(await ejecutar()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    vi.mocked(getCurrentUser).mockResolvedValue({ ...usuario, permissions: new Set([permiso]) } as never);
    expect(await ejecutar()).toMatchObject({ success: true });
  });
});
