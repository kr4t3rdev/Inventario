import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma';
import { revertirPuntosDeCompra } from '../services/reversion-ledger';

const input = { tenantId: 't1', ventaId: 'v1', origen: 'DEVOLUCION', devolucionId: 'd1' } as const;
const venta = { clienteId: 'c1', estado: 'FACTURADA', total: 1000, deletedAt: null };
const original = { historialId: 'h1', clienteId: 'c1', programaId: 'p1', tipo: 'COMPRA', referenciaId: 'v1', puntos: 7 };
const db = {
  $queryRaw: vi.fn(), devolucionVenta: { findFirst: vi.fn(), aggregate: vi.fn() },
  historialPuntos: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  clienteLealtad: { findFirst: vi.fn(), update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([venta]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  db.devolucionVenta.findFirst.mockResolvedValue({ devolucionId: 'd1' });
  db.devolucionVenta.aggregate.mockResolvedValue({ _sum: { total: 333 } });
  db.historialPuntos.findFirst.mockResolvedValueOnce(original).mockResolvedValueOnce(null);
  db.historialPuntos.findMany.mockResolvedValue([]);
  db.clienteLealtad.findFirst.mockResolvedValue({ saldoPuntos: 1 });
});
it('permite reversión de puntos ya gastados, conserva historial original y no modifica ganados', async () => {
  expect(await revertirPuntosDeCompra(tx, input)).toBe(2);
  expect(db.$queryRaw.mock.calls.map(c => c.slice(1))).toEqual([['v1', 't1'], ['c1', 't1']]);
  expect(db.devolucionVenta.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't1', ventaId: 'v1', estado: 'REGISTRADA', devolucionId: 'd1' } }));
  expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: {
    tenantId: 't1', clienteId: 'c1', programaId: 'p1', puntos: -2, tipo: 'REVERSO_COMPRA', referenciaId: 'v1',
    saldoAcumulado: -1, idempotenciaKey: 'REVERSO_COMPRA-["h1","DEVOLUCION","d1"]',
  } });
  expect(db.clienteLealtad.update).toHaveBeenCalledWith({ where: { tenantId: 't1', clienteId: 'c1' }, data: { saldoPuntos: -1 } });
});
it('la siguiente parcial solo añade el delta acumulado', async () => {
  db.devolucionVenta.aggregate.mockResolvedValue({ _sum: { total: 666 } });
  db.historialPuntos.findMany.mockResolvedValue([{ puntos: -2 }]);
  db.clienteLealtad.findFirst.mockResolvedValue({ saldoPuntos: -1 });
  expect(await revertirPuntosDeCompra(tx, { ...input, devolucionId: 'd2' })).toBe(2);
  expect(db.clienteLealtad.update).toHaveBeenCalledWith(expect.objectContaining({ data: { saldoPuntos: -3 } }));
});
it('repetición no escribe', async () => {
  db.historialPuntos.findFirst.mockReset().mockResolvedValueOnce(original).mockResolvedValueOnce({
    ...original, tipo: 'REVERSO_COMPRA', puntos: -2,
  });
  expect(await revertirPuntosDeCompra(tx, input)).toBe(0);
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
  expect(db.clienteLealtad.update).not.toHaveBeenCalled();
});
it('legacy sin crédito no crea movimiento', async () => {
  db.historialPuntos.findFirst.mockReset().mockResolvedValue(null);
  expect(await revertirPuntosDeCompra(tx, input)).toBe(0);
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
it('anulación confirmada revierte todos los puntos, sin consultar devolución', async () => {
  db.$queryRaw.mockReset().mockResolvedValueOnce([{ ...venta, estado: 'ANULADA', deletedAt: new Date() }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  expect(await revertirPuntosDeCompra(tx, { tenantId: 't1', ventaId: 'v1', origen: 'ANULACION' })).toBe(7);
  expect(db.devolucionVenta.aggregate).not.toHaveBeenCalled();
});
it('no opera si la devolución no pertenece a la venta del tenant', async () => {
  db.devolucionVenta.findFirst.mockResolvedValue(null);
  await expect(revertirPuntosDeCompra(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
it('no mezcla el crédito histórico con un perfil de otro programa', async () => {
  db.clienteLealtad.findFirst.mockResolvedValue(null);
  await expect(revertirPuntosDeCompra(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
it('rechaza la venta ausente en el tenant antes de consultar el ledger', async () => {
  db.$queryRaw.mockReset().mockResolvedValue([]);
  await expect(revertirPuntosDeCompra(tx, input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  expect(db.historialPuntos.findFirst).not.toHaveBeenCalled();
});
it('no bloquea una devolución histórica sin crédito ni total registrado', async () => {
  db.$queryRaw.mockReset().mockResolvedValueOnce([{ ...venta, total: null }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  db.historialPuntos.findFirst.mockReset().mockResolvedValue(null);
  expect(await revertirPuntosDeCompra(tx, input)).toBe(0);
  expect(db.historialPuntos.create).not.toHaveBeenCalled();
});
