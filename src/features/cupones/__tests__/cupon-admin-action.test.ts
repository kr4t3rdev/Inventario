import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { cupon, cuponUso } = vi.hoisted(() => ({
  cupon: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  cuponUso: { findMany: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ prisma: { cupon, cuponUso } }));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import * as actions from '../actions';
const { createCuponAction, updateCuponAction, getCuponesAction, getCuponUsosAction } = actions;

const permiso = 'operaciones.cupones.gestionar';
const usuario = (permissions: string[], licencia = true) =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: 'u1', tenantId: 't1', role: 'regularUser', tenantRole: 'dependiente', isActive: true,
    permissions: new Set(permissions), planFeatures: { 'cupones-promociones': licencia },
  } as never);

beforeEach(() => {
  vi.resetAllMocks();
  cupon.create.mockResolvedValue({ cuponId: 'c1' });
  cupon.update.mockResolvedValue({ cuponId: 'c1' });
});

describe('administrar cupones requiere licencia y permiso propio', () => {
  const crear = () => createCuponAction({ codigo: 'CUPON', valor: 10, tipo: 'PORCENTAJE', validoDesde: new Date(0) });
  const editar = () => updateCuponAction({ cuponId: 'c1', valor: 15 });
  it.each([crear, editar])('permiso de venta no autoriza una mutación administrativa', async (ejecutar) => {
    usuario(['ventas.venta.registrar']);
    expect(await ejecutar()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(cupon.findFirst).not.toHaveBeenCalled();
    expect(cupon.create).not.toHaveBeenCalled();
    expect(cupon.update).not.toHaveBeenCalled();
  });

  it.each([crear, editar])('permiso administrativo no sustituye la licencia', async (ejecutar) => {
    usuario([permiso], false);
    expect(await ejecutar()).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(cupon.findFirst).not.toHaveBeenCalled();
    expect(cupon.create).not.toHaveBeenCalled();
    expect(cupon.update).not.toHaveBeenCalled();
  });

  it('permite delegar la gestión sin permiso de venta y solo para el tenant activo', async () => {
    usuario([permiso]);
    expect(await crear()).toMatchObject({ success: true });
    expect(cupon.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tenantId: 't1', codigo: 'CUPON' }) });
    expect(await editar()).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(cupon.update).not.toHaveBeenCalled();
    cupon.findFirst.mockResolvedValueOnce({ cuponId: 'c1' });
    expect(await editar()).toMatchObject({ success: true });
    expect(cupon.findFirst).toHaveBeenLastCalledWith({ where: { cuponId: 'c1', tenantId: 't1' } });
    expect(cupon.update).toHaveBeenCalledWith({ where: { cuponId: 'c1', tenantId: 't1' }, data: { valor: 15 } });
  });
});

describe('lecturas administrativas de cupones', () => {
  it.each([() => getCuponesAction(), () => getCuponUsosAction('c1')])(
    'bloquea consulta sin permiso o sin licencia antes de leer',
    async (consultar) => {
      usuario(['ventas.venta.registrar']);
      expect(await consultar()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      usuario([permiso], false);
      expect(await consultar()).toMatchObject({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE' } });
      expect(cupon.findMany).not.toHaveBeenCalled();
      expect(cupon.findFirst).not.toHaveBeenCalled();
      expect(cuponUso.findMany).not.toHaveBeenCalled();
    },
  );

  it('limita catálogo y usos administrativos al tenant activo', async () => {
    usuario([permiso]);
    cupon.findMany.mockResolvedValue([]);
    cuponUso.findMany.mockResolvedValue([]);
    expect(await getCuponesAction()).toMatchObject({ success: true });
    expect(cupon.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't1', activo: true } }));
    expect(await getCuponUsosAction('c1')).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(cuponUso.findMany).not.toHaveBeenCalled();
    cupon.findFirst.mockResolvedValueOnce({ cuponId: 'c1' });
    expect(await getCuponUsosAction('c1')).toMatchObject({ success: true });
    expect(cupon.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { cuponId: 'c1', tenantId: 't1' } }));
    expect(cuponUso.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { cuponId: 'c1', tenantId: 't1' } }));
  });

  it('no expone la búsqueda legada de registros completos por código', () => {
    expect(actions).not.toHaveProperty('getCuponByCodigoAction');
  });
});
