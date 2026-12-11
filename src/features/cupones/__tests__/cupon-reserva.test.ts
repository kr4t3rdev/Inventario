import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma';
import { registrarUsoCupon } from '../services/cupon-reserva';

const data = { tenantId: 't1', ventaId: 'v1', cuponId: 'cup1', clienteId: 'c1', descuentoAplicado: 150, canal: 'POS' };
const db = {
  $queryRaw: vi.fn(),
  cuponUso: { findFirst: vi.fn(), create: vi.fn() },
  cupon: { update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([{ clienteId: 'c1' }]).mockResolvedValueOnce([{ cuponId: 'cup1' }]);
  db.cuponUso.findFirst.mockResolvedValue(null);
});

describe('registro transaccional idempotente de cupón', () => {
  it('bloquea venta y cupón del tenant antes de registrar uso', async () => {
    expect(await registrarUsoCupon(tx, data)).toBe(true);
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(['v1', 't1']);
    expect(db.$queryRaw.mock.calls[1].slice(1)).toEqual(['cup1', 't1']);
    expect(db.cuponUso.create).toHaveBeenCalledWith({ data });
    expect(db.cupon.update).toHaveBeenCalledWith({
      where: { cuponId: 'cup1', tenantId: 't1' }, data: { vecesUsado: { increment: 1 } },
    });
  });

  it('replay exacto no consume otra vez', async () => {
    db.cuponUso.findFirst.mockResolvedValue(data);
    expect(await registrarUsoCupon(tx, data)).toBe(false);
    expect(db.cuponUso.create).not.toHaveBeenCalled();
    expect(db.cupon.update).not.toHaveBeenCalled();
  });

  it.each([{ cuponId: 'otro' }, { clienteId: 'otro' }, { descuentoAplicado: 200 }, { canal: 'WEB' }])(
    'rechaza un replay que cambia el canje %j', async (cambio) => {
      db.cuponUso.findFirst.mockResolvedValue({ ...data, ...cambio });
      await expect(registrarUsoCupon(tx, data)).rejects.toMatchObject({ code: 'CUPON_CONFLICTO' });
      expect(db.cuponUso.create).not.toHaveBeenCalled();
    },
  );

  it('rechaza venta ajena o inexistente sin escribir', async () => {
    db.$queryRaw.mockReset().mockResolvedValue([]);
    await expect(registrarUsoCupon(tx, data)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
});
