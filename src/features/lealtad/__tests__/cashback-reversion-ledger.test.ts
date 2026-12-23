import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { retenerEventoLealtad } from '@/features/automatizacion/services/outbox-lealtad';
vi.mock('@/features/automatizacion/services/outbox-lealtad', () => ({ retenerEventoLealtad: vi.fn() }));
import { revertirCashbackBajoLock } from '../services/cashback-reversion-ledger';

const input = { tenantId: 't1', ventaId: 'v1', clienteId: 'c1', origen: 'DEVOLUCION', devolucionId: 'd1' } as const;
const uso = { usoId: 'u1', descuentoAplicado: 0, cashbackProgramaId: 'p1', cashbackMoneda: 'CUP',
  cashbackPorcentajeBps: 1000, cashbackBaseCentavos: 1000, cashbackRecompensaCentavos: 100,
  cashbackPuntos: 100, cashbackPuntosMinimos: 100, cashbackValorCanjeCentavos: 100,
  cashbackLineas: [{ ventaItemId: 'i1', cantidadOriginal: 3, baseElegibleCentavos: 1000 }] };
const original = { historialId: 'h1', clienteId: 'c1', programaId: 'p1', tipo: 'CASHBACK', referenciaId: 'u1', puntos: 100 };
const db = {
  cuponUso: { findFirst: vi.fn() }, ventaItem: { findMany: vi.fn() }, devolucionVentaItem: { findMany: vi.fn() },
  historialPuntos: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  clienteLealtad: { findFirst: vi.fn(), update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
beforeEach(() => {
  vi.resetAllMocks();
  db.cuponUso.findFirst.mockResolvedValue(uso);
  db.ventaItem.findMany.mockResolvedValue([{ id: 'i1', cantidad: 3, total: 1000 }]);
  db.devolucionVentaItem.findMany.mockResolvedValue([{ ventaItemId: 'i1', cantidad: 1 }]);
  db.historialPuntos.findFirst.mockResolvedValueOnce(original).mockResolvedValueOnce(null);
  db.historialPuntos.findMany.mockResolvedValue([]);
  db.clienteLealtad.findFirst.mockResolvedValue({ saldoPuntos: 1 });
  db.historialPuntos.create.mockResolvedValue({ historialId: 'hr', puntos: -33, createdAt: new Date(0) });
  vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'false');
});
it('revierte únicamente puntos de base elegible acumulada y permite saldo negativo', async () => {
  expect(await revertirCashbackBajoLock(tx, input)).toBe(33);
  expect(db.devolucionVentaItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { devolucion: { tenantId: 't1', ventaId: 'v1', estado: 'REGISTRADA' },
      ventaItem: { ventaId: 'v1', venta: { tenantId: 't1' } }, ventaItemId: { in: ['i1'] } },
  }));
  expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: {
    tenantId: 't1', clienteId: 'c1', programaId: 'p1', puntos: -33, tipo: 'REVERSO_CASHBACK',
    referenciaId: 'u1', saldoAcumulado: -32, idempotenciaKey: 'REVERSO_CASHBACK-["h1","DEVOLUCION","d1"]',
  } });
  expect(db.clienteLealtad.update).toHaveBeenCalledWith({ where: { tenantId: 't1', clienteId: 'c1' }, data: { saldoPuntos: -32 } });
});
it('última devolución compensa exactamente todo lo acreditado', async () => {
  db.devolucionVentaItem.findMany.mockResolvedValue([{ ventaItemId: 'i1', cantidad: 3 }]);
  db.historialPuntos.findMany.mockResolvedValue([{ puntos: -66 }]);
  expect(await revertirCashbackBajoLock(tx, input)).toBe(34);
});
it('anulación usa todo el saldo histórico sin consultar devolución', async () => {
  expect(await revertirCashbackBajoLock(tx, { tenantId: 't1', ventaId: 'v1', clienteId: 'c1', origen: 'ANULACION' })).toBe(100);
  expect(db.devolucionVentaItem.findMany).not.toHaveBeenCalled();
});
it('replay exacto no escribe y conflicto de movimiento falla', async () => {
  db.historialPuntos.findFirst.mockReset().mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...original, tipo: 'REVERSO_CASHBACK', puntos: -33 });
  expect(await revertirCashbackBajoLock(tx, input)).toBe(0);
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
  db.historialPuntos.findFirst.mockReset().mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...original, tipo: 'REVERSO_CASHBACK', puntos: 33 });
  await expect(revertirCashbackBajoLock(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
});
it('sin acreditación histórica no fabrica una reversión', async () => {
  db.historialPuntos.findFirst.mockReset().mockResolvedValue(null);
  expect(await revertirCashbackBajoLock(tx, input)).toBe(0);
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
it('sin uso cashback no toca historial de compras monetarias', async () => {
  db.cuponUso.findFirst.mockResolvedValue(null);
  expect(await revertirCashbackBajoLock(tx, input)).toBe(0);
  expect(db.historialPuntos.findFirst).not.toHaveBeenCalled();
});
it('si faltan líneas, revierte la operación con conflicto', async () => {
  db.ventaItem.findMany.mockResolvedValueOnce([]);
  await expect(revertirCashbackBajoLock(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
it('no mezcla perfil de programa', async () => {
  db.clienteLealtad.findFirst.mockResolvedValue(null);
  await expect(revertirCashbackBajoLock(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllEnvs());
it.each([[true, 'true'], [false, 'true'], [true, 'false']] as const)('retiene solo ajuste real autorizado %s/%s', async (autorizado, flag) => {
  vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', flag);
  expect(await revertirCashbackBajoLock(tx, input, autorizado)).toBe(33);
  if (autorizado && flag === 'true') expect(retenerEventoLealtad).toHaveBeenCalledWith(tx, {
    tenantId: 't1', clienteId: 'c1', tipo: 'cashback_revertido', referenciaId: 'hr',
    datos: { puntos: -33, moneda: 'CUP' }, ahora: new Date(0),
  });
  else expect(retenerEventoLealtad).not.toHaveBeenCalled();
});
