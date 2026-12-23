import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { otorgarCashbackPorUso } from '../services/cashback-ledger-service';

const data = { tenantId: 't1', clienteId: 'c1', ventaId: 'v1' };
const uso = { usoId: 'u1', clienteId: 'c1', descuentoAplicado: 0, cashbackProgramaId: 'p1',
  cashbackMoneda: 'CUP', cashbackPorcentajeBps: 1000, cashbackBaseCentavos: 1000,
  cashbackRecompensaCentavos: 100, cashbackPuntos: 100, cashbackPuntosMinimos: 100,
  cashbackValorCanjeCentavos: 100, cashbackLineas: [{ ventaItemId: 'i1', cantidadOriginal: 2, baseElegibleCentavos: 1000 }] };
const perfil = { programaId: 'p1', saldoPuntos: -25, puntosGanados: 500 };
const db = {
  $queryRaw: vi.fn(), cuponUso: { findFirst: vi.fn() }, ventaItem: { findMany: vi.fn() },
  historialPuntos: { findFirst: vi.fn(), create: vi.fn() },
  clienteLealtad: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([{ clienteId: 'c1' }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  db.cuponUso.findFirst.mockResolvedValue(uso);
  db.ventaItem.findMany.mockResolvedValue([{ id: 'i1', cantidad: 2, total: 1000 }]);
  db.historialPuntos.findFirst.mockResolvedValue(null);
  db.historialPuntos.create.mockResolvedValue({ historialId: 'h1' });
  db.clienteLealtad.findFirst.mockResolvedValue(perfil);
  db.clienteLealtad.create.mockResolvedValue({ ...perfil, saldoPuntos: 0, puntosGanados: 0 });
});
describe('cashback histórico e independiente de compra', () => {
  it('acredita recompensa de uso persistido y compensa saldo negativo', async () => {
    expect(await otorgarCashbackPorUso(tx, data)).toEqual({ puntos: 100, historialId: 'h1' });
    expect(db.$queryRaw.mock.calls.map(c => c.slice(1))).toEqual([['v1', 't1'], ['c1', 't1']]);
    expect(db.cuponUso.findFirst).toHaveBeenCalledWith({ where: data, include: { cashbackLineas: true } });
    expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: {
      tenantId: 't1', clienteId: 'c1', programaId: 'p1', puntos: 100, tipo: 'CASHBACK',
      referenciaId: 'u1', saldoAcumulado: 75, idempotenciaKey: 'CASHBACK-u1',
    } });
    expect(db.clienteLealtad.update).toHaveBeenCalledWith({ where: { tenantId: 't1', clienteId: 'c1' },
      data: { saldoPuntos: 75, puntosGanados: { increment: 100 } } });
  });
  it('crea perfil aun si puntos ordinarios eran cero', async () => {
    db.clienteLealtad.findFirst.mockResolvedValue(null);
    await otorgarCashbackPorUso(tx, data);
    expect(db.clienteLealtad.create).toHaveBeenCalledWith({ data: { tenantId: 't1', clienteId: 'c1', programaId: 'p1', saldoPuntos: 0 } });
  });
  it('replay no duplica movimiento', async () => {
    db.historialPuntos.findFirst.mockResolvedValue({ historialId: 'prev', clienteId: 'c1', programaId: 'p1',
      tipo: 'CASHBACK', referenciaId: 'u1', puntos: 100 });
    expect(await otorgarCashbackPorUso(tx, data)).toEqual({ puntos: 100, historialId: 'prev' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
    expect(db.clienteLealtad.update).not.toHaveBeenCalled();
  });
  it.each([null, { ...uso, cashbackPuntos: 0 }, { ...uso, cashbackLineas: [] }, { ...uso, descuentoAplicado: 10 }])('rechaza evidencia incompleta %j', async (u) => {
    db.cuponUso.findFirst.mockResolvedValue(u);
    await expect(otorgarCashbackPorUso(tx, data)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });
  it.each([{ ...perfil, programaId: 'otro' }, { ...perfil, saldoPuntos: 2147483647 }, { ...perfil, puntosGanados: 2147483647 }])('no cruza programas ni desborda acumulados %j', async p => {
    db.clienteLealtad.findFirst.mockResolvedValue(p);
    await expect(otorgarCashbackPorUso(tx, data)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });
  it('rechaza movimiento de identidad ocupada por otra recompensa', async () => {
    db.historialPuntos.findFirst.mockResolvedValue({ clienteId: 'c1', programaId: 'p1', tipo: 'CASHBACK',
      referenciaId: 'u1', puntos: 99 });
    await expect(otorgarCashbackPorUso(tx, data)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
    expect(db.clienteLealtad.update).not.toHaveBeenCalled();
  });
});
