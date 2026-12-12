import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: {
  $queryRaw: vi.fn(), programaLealtad: { findFirst: vi.fn() },
  historialPuntos: { findFirst: vi.fn(), create: vi.fn() },
  clienteLealtad: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() }, cliente: { update: vi.fn() },
} }));
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn((fn) => fn(db)) } }));
import { acumularPuntosPorCompraVenta } from '../services/lealtad-integration';

const input = { tenantId: 't1', clienteId: 'c1', ventaId: 'v1', totalCompra: 999999 };
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([{ clienteId: 'c1', total: 199 }]).mockResolvedValueOnce([{ clienteId: 'c1' }]);
  db.programaLealtad.findFirst.mockResolvedValue({ programaId: 'p1', puntosPorPeso: 2 });
  db.historialPuntos.findFirst.mockResolvedValue(null);
  db.clienteLealtad.findFirst.mockResolvedValue({ programaId: 'p1', saldoPuntos: 5 });
});

describe('integración de compra usa venta persistida', () => {
  it('conserva retorno legacy pero usa total real, no el argumento', async () => {
    expect(await acumularPuntosPorCompraVenta(input)).toEqual({ puntos: 3, motivo: 'OK' });
    expect(db.historialPuntos.create).toHaveBeenCalledWith({ data: expect.objectContaining({ puntos: 3, idempotenciaKey: 'COMPRA-v1' }) });
    expect(db.cliente.update).toHaveBeenCalledWith({ where: { tenantId: 't1', clienteId: 'c1' }, data: {
      ultimaCompra: expect.any(Date), totalComprado: { increment: 199 }, cantidadCompras: { increment: 1 },
    } });
  });

  it('un replay no modifica CDP ni saldo', async () => {
    db.historialPuntos.findFirst.mockResolvedValue({ clienteId: 'c1', tipo: 'COMPRA', referenciaId: 'v1', puntos: 199 });
    expect(await acumularPuntosPorCompraVenta(input)).toEqual({ puntos: 199, motivo: 'Ya procesado' });
    expect(db.cliente.update).not.toHaveBeenCalled();
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });

  it('una venta ajena o inexistente no produce puntos ni CDP', async () => {
    db.$queryRaw.mockReset().mockResolvedValue([]);
    await expect(acumularPuntosPorCompraVenta(input)).rejects.toMatchObject({ code: 'VENTA_INVALIDA' });
    expect(db.cliente.update).not.toHaveBeenCalled();
    expect(db.historialPuntos.create).not.toHaveBeenCalled();
  });
});
