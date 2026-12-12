import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma';
import { registrarUsoCupon } from '../services/cupon-reserva';

const data = { tenantId: 't1', ventaId: 'v1', cuponId: 'cup1', clienteId: 'c1', descuentoAplicado: 150, canal: 'POS' };
const db = {
  $queryRaw: vi.fn(),
  cuponUso: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
  cupon: { findFirst: vi.fn(), update: vi.fn() },
};
const tx = db as unknown as Prisma.TransactionClient;
const cupon = { cuponId: 'cup1', activo: true, validoDesde: new Date('2020-01-01'),
  validoHasta: null, vecesUsado: 0, vecesMaximo: 1, vecesPorCliente: 1 };
const validar = () => true;
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValueOnce([{ clienteId: 'c1' }]).mockResolvedValueOnce([{ cuponId: 'cup1' }]);
  db.cuponUso.findFirst.mockResolvedValue(null);
  db.cupon.findFirst.mockResolvedValue(cupon);
  db.cuponUso.count.mockResolvedValue(0);
});

describe('registro transaccional idempotente de cupón', () => {
  it('bloquea venta y cupón del tenant antes de registrar uso', async () => {
    expect(await registrarUsoCupon(tx, data, validar)).toBe(true);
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
    expect(await registrarUsoCupon(tx, data, validar)).toBe(false);
    expect(db.cuponUso.create).not.toHaveBeenCalled();
    expect(db.cupon.update).not.toHaveBeenCalled();
  });

  it.each([{ cuponId: 'otro' }, { clienteId: 'otro' }, { descuentoAplicado: 200 }, { canal: 'WEB' }])(
    'rechaza un replay que cambia el canje %j', async (cambio) => {
      db.cuponUso.findFirst.mockResolvedValue({ ...data, ...cambio });
      await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_CONFLICTO' });
      expect(db.cuponUso.create).not.toHaveBeenCalled();
    },
  );

  it('rechaza venta ajena o inexistente sin escribir', async () => {
    db.$queryRaw.mockReset().mockResolvedValue([]);
    await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
});

describe('capacidad verificada bajo bloqueo', () => {
  it.each([
    { vecesUsado: 1 }, { activo: false }, { validoHasta: new Date('2020-02-01') },
    { validoDesde: new Date('2099-01-01') },
  ])('rechaza cupón agotado o no vigente %j', async (cambio) => {
    db.cupon.findFirst.mockResolvedValue({ ...cupon, ...cambio });
    await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
    expect(db.cupon.update).not.toHaveBeenCalled();
  });

  it('cuenta usos por cliente y tenant bajo el lock', async () => {
    db.cuponUso.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.count).toHaveBeenCalledWith({ where: { tenantId: 't1', cuponId: 'cup1', clienteId: 'c1' } });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });

  it('respeta usos persistidos aunque el contador histórico sea menor', async () => {
    db.cuponUso.count.mockResolvedValue(1);
    await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });

  it('una modificación del descuento o elegibilidad no acepta el neto anterior', async () => {
    const vigente = { ...cupon, valor: 5 };
    db.cupon.findFirst.mockResolvedValue(vigente);
    const comprobar = vi.fn().mockReturnValue(false);
    await expect(registrarUsoCupon(tx, data, comprobar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(comprobar).toHaveBeenCalledWith(vigente, 0);
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
});
