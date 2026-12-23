import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { cargarCashbackPos, snapshotCashbackPos } from '../services/cashback-pos-contexto';

const programa = { programaId: 'p1', activo: true, monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 };
const user = { tenantId: 't1', role: 'regularUser', planFeatures: {
  'cupones-promociones': true, 'lealtad-programa': true,
} } as unknown as AuthenticatedUser;
const findFirst = vi.fn();
const db = { programaLealtad: { findFirst } } as unknown as Prisma.TransactionClient;
beforeEach(() => { vi.resetAllMocks(); findFirst.mockResolvedValue(programa); });
afterEach(() => vi.unstubAllEnvs());
it.each([undefined, 'false', 'TRUE', '1'])('flag %s no consulta programa', async flag => {
  vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', flag);
  expect(await cargarCashbackPos(db, user, 't1', 'c1', 50)).toBeNull();
  expect(findFirst).not.toHaveBeenCalled();
});
it('sin cliente, tenant correcto o prestaciones activas no consulta', async () => {
  vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
  await expect(cargarCashbackPos(db, user, 't2', 'c1', 0)).resolves.toBeNull();
  await expect(cargarCashbackPos(db, user, 't1', null, 0)).resolves.toBeNull();
  await expect(cargarCashbackPos(db, { ...user, planFeatures: { 'cupones-promociones': true } }, 't1', 'c1', 0)).resolves.toBeNull();
  expect(findFirst).not.toHaveBeenCalled();
});
it('selecciona programa activo canónico del tenant y moneda explícita de ventas CUP', async () => {
  vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
  expect(await cargarCashbackPos(db, user, 't1', 'c1', 50)).toEqual({
    programaId: 'p1', contexto: { habilitado: true, descuentoVenta: 50, monedaVenta: 'CUP', programa },
  });
  expect(findFirst).toHaveBeenCalledWith({ where: { tenantId: 't1', activo: true }, orderBy: { programaId: 'asc' },
    select: { programaId: true, activo: true, monedaCanje: true, puntosMinimos: true, valorCanje: true } });
});
it.each([null, { ...programa, monedaCanje: null }, { ...programa, monedaCanje: 'USD' }])('no infiere conversión %j', async p => {
  vi.stubEnv('CRM_CASHBACK_PUNTOS_ENABLED', 'true');
  findFirst.mockResolvedValue(p);
  expect(await cargarCashbackPos(db, user, 't1', 'c1', 0)).toBeNull();
});

const beneficio = { moneda: 'CUP', porcentajeBps: 1000, baseElegibleCentavos: 500, recompensaCentavos: 50,
  puntos: 50, puntosMinimos: 100, valorCanjeCentavos: 100,
  lineas: [{ indice: 1, cantidad: 2, baseElegibleCentavos: 500 }] };
it('mapea el índice canónico a id persistido de la línea, no al producto', () => {
  expect(snapshotCashbackPos('p1', beneficio, [{ id: 'i0', cantidad: 1 }, { id: 'i1', cantidad: 2 }])).toEqual({
    ...beneficio, programaId: 'p1', lineas: [{ ventaItemId: 'i1', cantidadOriginal: 2, baseElegibleCentavos: 500 }],
  });
  expect(() => snapshotCashbackPos('p1', beneficio, [{ id: 'i0', cantidad: 1 }])).toThrow('Cupón');
  expect(() => snapshotCashbackPos('p1', beneficio, [{ id: 'i0', cantidad: 1 }, { id: 'i1', cantidad: 1 }])).toThrow('Cupón');
});
