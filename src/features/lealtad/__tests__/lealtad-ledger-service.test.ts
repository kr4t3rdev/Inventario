import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { otorgarPuntosPorVenta } from '../services/lealtad-ledger-service';

const data = { tenantId: 't1', clienteId: 'c1', ventaId: 'v1' };
const db = {
  $queryRaw: vi.fn(), historialPuntos: { findFirst: vi.fn(), create: vi.fn() },
  devolucionVenta: { findFirst: vi.fn() }, programaLealtad: { findFirst: vi.fn() }, clienteLealtad: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
const programa = { programaId: 'p1', puntosPorPeso: 2 };
const perfil = { programaId: 'p1', saldoPuntos: 5 };
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([{ clienteId: 'c1', total: 199 }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  db.historialPuntos.findFirst.mockResolvedValue(null);
  db.devolucionVenta.findFirst.mockResolvedValue(null);
  db.programaLealtad.findFirst.mockResolvedValue(programa);
  db.clienteLealtad.findFirst.mockResolvedValue(perfil);
  db.clienteLealtad.create.mockResolvedValue({ ...perfil, saldoPuntos: 0 });
});

describe('ledger de compra confirmada', () => {
  it('bloquea venta y cliente scoped y escribe puntos por unidad monetaria', async () => {
    expect(await otorgarPuntosPorVenta(tx, data)).toEqual({ puntos: 3, motivo: 'OK', totalCompra: 199 });
    expect(db.$queryRaw.mock.calls.map((c) => c.slice(1))).toEqual([['v1', 't1'], ['c1', 't1']]);
    expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: {
      tenantId: 't1', clienteId: 'c1', programaId: 'p1', tipo: 'COMPRA', referenciaId: 'v1',
      puntos: 3, saldoAcumulado: 8, idempotenciaKey: 'COMPRA-v1',
    } });
    expect(db.clienteLealtad.update).toHaveBeenCalledWith({ where: { clienteId: 'c1', tenantId: 't1' },
      data: { saldoPuntos: 8, puntosGanados: { increment: 3 } } });
  });

  it('no pierde un punto por representación binaria de un ratio decimal', async () => {
    db.$queryRaw.mockReset().mockResolvedValueOnce([{ clienteId: 'c1', total: 10000 }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
    db.programaLealtad.findFirst.mockResolvedValue({ ...programa, puntosPorPeso: 0.29 });
    expect((await otorgarPuntosPorVenta(tx, data)).puntos).toBe(29);
  });

  it('crea el perfil solo después de comprobar al cliente del tenant', async () => {
    db.clienteLealtad.findFirst.mockResolvedValue(null);
    await otorgarPuntosPorVenta(tx, data);
    expect(db.clienteLealtad.create).toHaveBeenCalledWith({ data: { tenantId: 't1', clienteId: 'c1', programaId: 'p1', saldoPuntos: 0 } });
    expect(db.historialPuntos.create.mock.calls[0][0].data.saldoAcumulado).toBe(3);
  });

  it('reconoce la clave legacy antes de consultar programa activo', async () => {
    db.historialPuntos.findFirst.mockResolvedValue({ clienteId: 'c1', tipo: 'COMPRA', referenciaId: 'v1', puntos: 199 });
    expect(await otorgarPuntosPorVenta(tx, data)).toEqual({ puntos: 199, motivo: 'Ya procesado', totalCompra: 199 });
    expect(db.programaLealtad.findFirst).not.toHaveBeenCalled();
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
    expect(db.clienteLealtad.update).not.toHaveBeenCalled();
  });

  it('rechaza una referencia ya usada por otro cliente', async () => {
    db.historialPuntos.findFirst.mockResolvedValue({ clienteId: 'otro', tipo: 'COMPRA', referenciaId: 'v1' });
    await expect(otorgarPuntosPorVenta(tx, data)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });

  it.each([{ filas: [] }, { filas: [{ clienteId: 'otro', total: 199 }] }, { filas: [{ clienteId: 'c1', total: null }] }])('rechaza venta inválida %j', async ({ filas }) => {
    db.$queryRaw.mockReset().mockResolvedValueOnce(filas);
    await expect(otorgarPuntosPorVenta(tx, data)).rejects.toMatchObject({ code: 'VENTA_INVALIDA' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });

  it('rechaza cliente inexistente en tenant sin crear perfil', async () => {
    db.$queryRaw.mockReset().mockResolvedValueOnce([{ clienteId: 'c1', total: 199 }]).mockResolvedValueOnce([]);
    await expect(otorgarPuntosPorVenta(tx, data)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.clienteLealtad.create).not.toHaveBeenCalled();
  });

  it('no mezcla el historial con un perfil de otro programa', async () => {
    db.clienteLealtad.findFirst.mockResolvedValue({ ...perfil, programaId: 'otro' });
    await expect(otorgarPuntosPorVenta(tx, data)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });

  it.each([null, { ...programa, puntosPorPeso: 0.1 }])('sin programa o puntos no escribe %j', async (p) => {
    db.programaLealtad.findFirst.mockResolvedValue(p);
    expect((await otorgarPuntosPorVenta(tx, data)).puntos).toBe(0);
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });
});
