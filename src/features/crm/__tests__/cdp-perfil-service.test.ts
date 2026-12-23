import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { registrarCompraEnPerfil } from '../services/cdp-perfil-service';

const compra = { tenantId: 't1', clienteId: 'c1', ventaId: 'v1' };
const fecha = new Date('2026-12-01T12:00:00Z');
function fixture() {
  const db = { venta: { updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    findUniqueOrThrow: vi.fn().mockResolvedValue({ total: 199, costoVentaFecha: fecha }) },
    $executeRaw: vi.fn().mockResolvedValue(1) };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}
describe('writer CDP por compra', () => {
  it('reclama una venta confirmada y solo usa total y fecha persistidos', async () => {
    const { db, tx } = fixture();
    await expect(registrarCompraEnPerfil(tx, compra)).resolves.toBe(true);
    expect(db.venta.updateMany).toHaveBeenCalledWith({ where: {
      ...compra, cdpCompraProcesada: false, deletedAt: null, estado: { in: ['ENTREGADA', 'FACTURADA'] },
    }, data: { cdpCompraProcesada: true } });
    expect(db.venta.findUniqueOrThrow).toHaveBeenCalledWith({ where: compra, select: { total: true, costoVentaFecha: true } });
    expect(db.$executeRaw.mock.calls[0].slice(1)).toEqual([199, fecha, 'c1', 't1']);
  });
  it('venta previamente procesada, histórica o ajena no produce cambios', async () => {
    const { db, tx } = fixture();
    db.venta.updateMany.mockResolvedValue({ count: 0 });
    await expect(registrarCompraEnPerfil(tx, compra)).resolves.toBe(false);
    expect(db.venta.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it.each([{ total: null, costoVentaFecha: fecha }, { total: -1, costoVentaFecha: fecha }, { total: 1, costoVentaFecha: null }])('rechaza venta sin datos canónicos %j', async (venta) => {
    const { db, tx } = fixture();
    db.venta.findUniqueOrThrow.mockResolvedValue(venta);
    await expect(registrarCompraEnPerfil(tx, compra)).rejects.toMatchObject({ code: 'VENTA_INVALIDA' });
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('si falta cliente del tenant propaga error para rollback', async () => {
    const { db, tx } = fixture();
    db.$executeRaw.mockResolvedValue(0);
    await expect(registrarCompraEnPerfil(tx, compra)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
