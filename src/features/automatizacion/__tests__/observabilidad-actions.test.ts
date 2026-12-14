import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getEjecucionesTriggerAction, getEstadoAutomatizacionAction, simularEventoRetenidoAction }
  from '../actions-observabilidad';
import { simularEventoRetenido } from '../services/outbox-simulacion';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('../services/outbox-simulacion', () => ({ simularEventoRetenido: vi.fn() }));
const { db } = vi.hoisted(() => ({ db: {
  triggerEjecucion: { findMany: vi.fn() }, eventoLealtadOutbox: { groupBy: vi.fn() },
  entregaWebhookCrm: { groupBy: vi.fn(), count: vi.fn() },
  $transaction: vi.fn((fn) => fn({})),
} }));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
const actor = { userId: 'u-1', tenantId: 't-1', role: 'regularUser', isActive: true,
  planFeatures: { 'automatizacion-triggers': true, 'automatizacion-webhooks': true },
  permissions: new Set(['operaciones.clientes.gestionar']) };
const id = 'crm-v1-' + 'a'.repeat(64);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', undefined);
  vi.mocked(getCurrentUser).mockResolvedValue(actor as never);
  db.eventoLealtadOutbox.groupBy.mockResolvedValue([
    { estado: 'RETENIDO', _count: { _all: 3 } }, { estado: 'SIMULADO', _count: { _all: 2 } },
  ]);
  db.entregaWebhookCrm.groupBy.mockResolvedValue([{ estado: 'PENDIENTE', _count: { _all: 2 } },
    { estado: 'ENVIADO', _count: { _all: 3 } }, { estado: 'FALLO_TERMINAL', _count: { _all: 1 } }]);
  db.entregaWebhookCrm.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
  db.triggerEjecucion.findMany.mockResolvedValue([
    { ejecucionId: 'e-1', triggerId: 'tr-1', clienteId: 'c-1', estado: 'FALLIDO',
      error: 'credencial privada', eventoData: { email: 'oculto@example.test' }, enviadoEn: new Date(0) },
    { ejecucionId: 'e-2', triggerId: 'tr-1', clienteId: 'c-2', estado: 'ENVIADO', enviadoEn: new Date(0) },
  ]);
  vi.mocked(simularEventoRetenido).mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe('observabilidad CRM por tenant, sin entrega real', () => {
  it('consulta ejecuciones con scope de relaciones, tamaño limitado y error saneado', async () => {
    const res = await getEjecucionesTriggerAction();
    expect(db.triggerEjecucion.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1', trigger: { tenantId: 't-1' }, cliente: { tenantId: 't-1' } },
      take: 20,
    }));
    expect(res).toMatchObject({ success: true, data: [
      { ejecucionId: 'e-1', estado: 'FALLIDO', error: 'La ejecución falló', enviadoEn: null },
      { ejecucionId: 'e-2', estado: 'ENVIADO', enviadoEn: '1970-01-01T00:00:00.000Z' },
    ] });
    expect(JSON.stringify(res)).not.toContain('credencial privada');
    expect(JSON.stringify(res)).not.toContain('oculto@example.test');
    expect(db.triggerEjecucion.findMany.mock.calls[0][0].select.error).toBeUndefined();
  });

  it('cuenta retenidos y simulados sin presentarlos como entregas', async () => {
    expect(await getEstadoAutomatizacionAction()).toMatchObject({ success: true,
      data: { retenidos: 3, simulados: 2, entregaHabilitada: false } });
    expect(db.eventoLealtadOutbox.groupBy).toHaveBeenCalledWith({
      by: ['estado'], where: { tenantId: 't-1' }, _count: { _all: true },
    });
  });

  it('mide entregas separadas y candidatos a revisión sin leer destinos, cuerpos o secretos', async () => {
    const res = await getEstadoAutomatizacionAction();
    expect(res).toMatchObject({ success: true, data: { entregas: { pendientes: 2, enProceso: 0,
      reintentos: 0, enviados: 3, fallosTerminales: 1, enviadosParaRevision: 2, fallosParaRevision: 1 } } });
    expect(db.entregaWebhookCrm.groupBy).toHaveBeenCalledWith({ by: ['estado'], where: { tenantId: 't-1' }, _count: { _all: true } });
    expect(db.entregaWebhookCrm.count).toHaveBeenCalledWith({ where: { tenantId: 't-1', estado: 'ENVIADO', enviadoEn: { lte: expect.any(Date) } } });
    expect(db.entregaWebhookCrm.count).toHaveBeenCalledWith({ where: { tenantId: 't-1', estado: 'FALLO_TERMINAL', terminalEn: { lte: expect.any(Date) } } });
    vi.mocked(getCurrentUser).mockResolvedValue({ ...actor, planFeatures: { 'automatizacion-triggers': true } } as never);
    expect(await getEstadoAutomatizacionAction()).toMatchObject({ success: true, data: { entregas: null } });
    expect(db.entregaWebhookCrm.groupBy).toHaveBeenCalledTimes(1);
  });

  it('simular exige flag explícito y un ID válido; solo transacción local del tenant', async () => {
    expect(await simularEventoRetenidoAction(id)).toMatchObject({
      success: false, error: { code: 'FEATURE_DISABLED' },
    });
    vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', 'true');
    expect(await simularEventoRetenidoAction('arbitrario')).toMatchObject({ success: false });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(await simularEventoRetenidoAction(id)).toMatchObject({
      success: true, data: { nuevo: true, estado: 'SIMULADO' },
    });
    expect(simularEventoRetenido).toHaveBeenCalledExactlyOnceWith({}, {
      tenantId: 't-1', id, ahora: expect.any(Date),
    });
  });

  it('sin permiso no consulta ni simula, incluso con features y flag', async () => {
    vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', 'true');
    vi.mocked(getCurrentUser).mockResolvedValue({ ...actor, permissions: new Set() } as never);
    for (const res of [await getEjecucionesTriggerAction(), await getEstadoAutomatizacionAction(),
      await simularEventoRetenidoAction(id)]) {
      expect(res).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    }
    expect(db.triggerEjecucion.findMany).not.toHaveBeenCalled();
    expect(db.eventoLealtadOutbox.groupBy).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
