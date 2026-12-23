import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { createTriggerAction, updateTriggerAction, disableTriggerAction, getTriggersAction } from '../actions';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { trigger } = vi.hoisted(() => ({ trigger: {
  create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn(),
} }));
vi.mock('@/lib/prisma', () => ({ prisma: { triggerAutomatizacion: trigger } }));
const actor = {
  userId: 'u-1', tenantId: 't-1', role: 'regularUser', isActive: true,
  planFeatures: { 'automatizacion-triggers': true },
  permissions: new Set(['operaciones.clientes.gestionar']),
};
const nuevo = {
  nombre: 'Compra', evento: 'COMPRA_COMPLETADA', accion: 'EMAIL',
  condiciones: {}, payload: {}, canal: 'EMAIL', delayMinutos: 0, activo: true,
} as const;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue(actor as never);
  trigger.findFirst.mockResolvedValue({ triggerId: 'tr-1', tenantId: 't-1' });
  trigger.update.mockResolvedValue({ triggerId: 'tr-1' });
  trigger.create.mockResolvedValue({ triggerId: 'tr-1' });
  trigger.findMany.mockResolvedValue([]);
});

describe('acciones de configuración de triggers', () => {
  it('rechaza campos ajenos al esquema, relaciones y acciones no permitidas antes de escribir', async () => {
    for (const data of [{ tenantId: 't-2' }, { tenant: { connect: { tenantId: 't-2' } } },
      { accion: 'URL_ARBITRARIA' }, { delayMinutos: -1 }]) {
      expect(await updateTriggerAction({ triggerId: 'tr-1', ...data } as never)).toMatchObject({ success: false });
    }
    expect(trigger.update).not.toHaveBeenCalled();
    expect(await createTriggerAction({ ...nuevo, tenantId: 't-2' } as never)).toMatchObject({ success: false });
    expect(trigger.create).not.toHaveBeenCalled();
  });

  it('actualiza únicamente los campos explícitos con tenant en lectura y escritura', async () => {
    expect(await updateTriggerAction({ triggerId: 'tr-1', nombre: 'Nuevo' })).toMatchObject({ success: true });
    expect(trigger.findFirst).toHaveBeenCalledWith({ where: { triggerId: 'tr-1', tenantId: 't-1' } });
    expect(trigger.update).toHaveBeenCalledWith({
      where: { triggerId: 'tr-1', tenantId: 't-1' }, data: { nombre: 'Nuevo' },
    });
    trigger.findFirst.mockResolvedValueOnce(null);
    expect(await updateTriggerAction({ triggerId: 'ajeno', nombre: 'Nuevo' })).toMatchObject({ success: false });
    expect(trigger.update).toHaveBeenCalledTimes(1);
  });

  it('desactiva únicamente dentro del tenant', async () => {
    expect(await disableTriggerAction('tr-1')).toMatchObject({ success: true });
    expect(trigger.update).toHaveBeenCalledWith({
      where: { triggerId: 'tr-1', tenantId: 't-1' }, data: { activo: false },
    });
  });

  it('consulta solo metadatos, nunca payload o condiciones de acciones', async () => {
    expect(await getTriggersAction()).toMatchObject({ success: true, data: [] });
    expect(trigger.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1' },
      select: { triggerId: true, nombre: true, evento: true, accion: true, canal: true, activo: true, vecesMaximo: true },
    }));
  });

  it('un entitlement sin permiso no autoriza leer ni modificar triggers', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...actor, permissions: new Set() } as never);
    for (const res of [await getTriggersAction(), await createTriggerAction(nuevo),
      await updateTriggerAction({ triggerId: 'tr-1', nombre: 'x' }), await disableTriggerAction('tr-1')]) {
      expect(res).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    }
    expect(trigger.findMany).not.toHaveBeenCalled();
    expect(trigger.findFirst).not.toHaveBeenCalled();
    expect(trigger.create).not.toHaveBeenCalled();
    expect(trigger.update).not.toHaveBeenCalled();
  });
});
