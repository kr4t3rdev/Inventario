import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { registrarUsoCupon } from '../services/cupon-reserva';

const data = { tenantId: 't1', ventaId: 'v1', cuponId: 'cup1', clienteId: 'c1', descuentoAplicado: 150, canal: 'POS' };
const db = {
  $queryRaw: vi.fn(),
  cuponUso: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
  cupon: { findFirst: vi.fn(), update: vi.fn() },
  ventaItem: { findMany: vi.fn() },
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

const cashback = {
  programaId: 'p1', moneda: 'CUP', porcentajeBps: 1000, baseElegibleCentavos: 1000,
  recompensaCentavos: 100, puntos: 100, puntosMinimos: 100, valorCanjeCentavos: 100,
  lineas: [{ ventaItemId: 'i1', cantidadOriginal: 2, baseElegibleCentavos: 1000 }],
};
const datosCashback = { ...data, descuentoAplicado: 0, cashback };
const snapshotPersistido = { ...data, descuentoAplicado: 0, cashbackProgramaId: 'p1',
  cashbackMoneda: 'CUP', cashbackPorcentajeBps: 1000, cashbackBaseCentavos: 1000,
  cashbackRecompensaCentavos: 100, cashbackPuntos: 100, cashbackPuntosMinimos: 100,
  cashbackValorCanjeCentavos: 100, cashbackLineas: cashback.lineas };

describe('reserva de cashback', () => {
  beforeEach(() => {
    db.cupon.findFirst.mockResolvedValue({ ...cupon, tipo: 'CASHBACK_PUNTOS' });
    db.$queryRaw.mockResolvedValueOnce([{ programaId: 'p1', monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 }]);
    db.ventaItem.findMany.mockResolvedValue([{ id: 'i1', cantidad: 2, total: 1000 }]);
  });
  it('persiste unidades exactas y líneas de la venta sin alterar descuento', async () => {
    expect(await registrarUsoCupon(tx, datosCashback, async () => true)).toBe(true);
    expect(db.ventaItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ventaId: 'v1', venta: { tenantId: 't1' }, id: { in: ['i1'] } },
    }));
    const { cashbackLineas, ...campos } = snapshotPersistido;
    expect(db.cuponUso.create).toHaveBeenCalledWith({ data: {
      ...campos, cashbackLineas: { create: cashbackLineas },
    } });
  });
  it('espera revalidación asíncrona y no registra una recompensa desactualizada', async () => {
    await expect(registrarUsoCupon(tx, datosCashback, async () => false)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
  it('rechaza línea ajena', async () => {
    db.ventaItem.findMany.mockResolvedValueOnce([]);
    await expect(registrarUsoCupon(tx, datosCashback, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
  it('replay exacto conserva el cupo; evidencia diferente causa conflicto', async () => {
    db.cuponUso.findFirst.mockResolvedValue(snapshotPersistido);
    expect(await registrarUsoCupon(tx, datosCashback, validar)).toBe(false);
    db.$queryRaw.mockReset().mockResolvedValueOnce([{ clienteId: 'c1' }]);
    await expect(registrarUsoCupon(tx, { ...datosCashback, cashback: { ...cashback, puntos: 50 } }, validar))
      .rejects.toMatchObject({ code: 'CUPON_CONFLICTO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
  it.each([{ programaId: 'otro', monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 },
    { programaId: 'p1', monedaCanje: 'USD', puntosMinimos: 100, valorCanje: 100 },
    { programaId: 'p1', monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 101 }])('rechaza conversión cambiada bajo lock %j', async (programa) => {
    db.$queryRaw.mockReset().mockResolvedValueOnce([{ clienteId: 'c1' }]).mockResolvedValueOnce([{ cuponId: 'cup1' }])
      .mockResolvedValueOnce([programa]);
    await expect(registrarUsoCupon(tx, datosCashback, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
  it('no acepta snapshot de cupón monetario', async () => {
    db.cupon.findFirst.mockResolvedValue({ ...cupon, tipo: 'FIJO' });
    await expect(registrarUsoCupon(tx, datosCashback, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
  it('no convierte un cashback nuevo en descuento monetario', async () => {
    await expect(registrarUsoCupon(tx, data, validar)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
    expect(db.cuponUso.create).not.toHaveBeenCalled();
  });
});
