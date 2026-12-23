import { describe, expect, it, vi } from 'vitest';
import { getShiftExpected } from '../shift-expected';
import { compareShiftBalance } from '../shift-balance';

const turno = { id: 't', tenantId: 'empresa', fondoInicialCup: 10000, fondoInicialUsd: 100 };
const fixtureDb = (rows: unknown[], refund = 0) => ({
  venta: { findMany: vi.fn().mockResolvedValue(rows) },
  devolucionVenta: { aggregate: vi.fn().mockResolvedValue({ _sum: { montoReembolsado: refund } }) },
});
describe('esperados por medio y evidencias', () => {
  it('reconoce una factura a plazo sin medio explícito solo si CxC propia la respalda', async () => {
    const rows = [{ estado: 'FACTURADA', metodoPago: null, total: 700, montoEfectivo: 0, montoTarjeta: 0,
      montoTransferencia: 0, montoCredito: 0, factura: { cuentaPorCobrar: { tenantId: 'empresa', estado: 'PENDIENTE' } } }];
    const db = fixtureDb(rows);
    const expected = await getShiftExpected(db as never, turno);
    expect(expected.esperadoCredito).toBe(700);
    expect(expected.evidenciaCompleta).toBe(true);
    expect(db.venta.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { turnoId: 't', tenantId: 'empresa', deletedAt: null, estado: { notIn: ['PEDIDO', 'ANULADA'] } },
    }));
  });
  it('conserva el crédito histórico propio, nunca atribuye una deuda posterior o de otra empresa', async () => {
    const closed = { ...turno, estado: 'CERRADO', fechaCierre: new Date('2026-12-23') };
    const row = { estado: 'FACTURADA', metodoPago: null, total: 700, montoEfectivo: null, montoCredito: null };
    const evidence = (tenantId: string, createdAt: Date) => fixtureDb([{ ...row, factura: { cuentaPorCobrar: { tenantId, createdAt, estado: 'ANULADA' } } }]);
    expect(await getShiftExpected(evidence('empresa', new Date('2026-12-22')) as never, closed))
      .toMatchObject({ esperadoCredito: 700, evidenciaCompleta: true });
    expect(await getShiftExpected(evidence('empresa', new Date('2026-12-24')) as never, closed))
      .toMatchObject({ esperadoCredito: 0, evidenciaCompleta: false });
    expect(await getShiftExpected(evidence('otra', new Date('2026-12-22')) as never, closed))
      .toMatchObject({ esperadoCredito: 0, evidenciaCompleta: false });
    expect(await getShiftExpected(evidence('empresa', new Date('2026-12-22')) as never, turno))
      .toMatchObject({ esperadoCredito: 0, evidenciaCompleta: false });
  });
  it('rechaza una partida no respaldada aunque la suma contada sea cero', async () => {
    const db = fixtureDb([{ estado: 'FACTURADA', metodoPago: null, total: 700, factura: null }]);
    const expected = await getShiftExpected(db as never, turno);
    expect(expected.evidenciaCompleta).toBe(false);
    expect(compareShiftBalance(expected, { totalEfectivoCup: 10000, totalEfectivoUsd: 100,
      totalTarjeta: 0, totalTransferencia: 0, totalCredito: 0 }).coincide).toBe(false);
  });
  it('no suma pedidos entregados sin cobro ni compensa USD con CUP', async () => {
    const db = fixtureDb([{ estado: 'ENTREGADA', metodoPago: null, total: 500, montoEfectivo: 0 }]);
    const expected = await getShiftExpected(db as never, turno);
    expect(expected.totalVentaTurno).toBe(0);
    expect(compareShiftBalance(expected, { totalEfectivoCup: 10000, totalEfectivoUsd: 0,
      totalTarjeta: 0, totalTransferencia: 0, totalCredito: 0 }).coincide).toBe(false);
  });
});
