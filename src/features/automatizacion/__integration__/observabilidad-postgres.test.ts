import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getWebhooksAction } from '../actions';
import { getEjecucionesTriggerAction, getEstadoAutomatizacionAction, simularEventoRetenidoAction }
  from '../actions-observabilidad';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { crearEventoLealtad } from '../services/evento-lealtad';

vi.mock('@/lib/server-actions/get-current-user');
assertDisposableDatabase(process.env);
let db: PrismaClient;
let verified = false;
const tenants = [crypto.randomUUID(), crypto.randomUUID()];
const clientes = [crypto.randomUUID(), crypto.randomUUID()];
const triggers = [crypto.randomUUID(), crypto.randomUUID()];
const evento = {
  tipo: 'COMPRA_COMPLETADA', tenantId: tenants[0], clienteId: clientes[0],
  referenciaId: 'venta-test', datos: { totalCentavos: 450 }, ahora: new Date(0),
} as const;
const id = crearEventoLealtad(evento).id;

beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  vi.stubEnv('TENANT_ISOLATION_MODE', 'enforce');
  for (const [i, tenantId] of tenants.entries()) {
    await db.tenant.create({ data: { tenantId, nombre: 'Automatización test' } });
    await db.cliente.create({ data: { tenantId, clienteId: clientes[i], nombre: 'Cliente test' } });
    await db.triggerAutomatizacion.create({ data: {
      tenantId, triggerId: triggers[i], nombre: 'Test', evento: 'COMPRA_COMPLETADA',
      accion: 'EMAIL', canal: 'EMAIL', condiciones: {}, payload: {},
    } });
    await db.webhookLealtad.create({ data: {
      tenantId, url: 'https://example.invalid/token-fixture?clave=fixture', eventos: ['COMPRA_COMPLETADA'],
      secreto: 'fixture-sintetico',
    } });
    await runWithTenantContext(tenantId, () => db.$transaction((tx) =>
      retenerEventoLealtad(tx, { ...evento, tenantId, clienteId: clientes[i] })));
  }
  const base = { tenantId: tenants[0], estado: 'FALLIDO', eventoData: { email: 'fixture@example.test' },
    error: 'error privado fixture' };
  await db.triggerEjecucion.createMany({ data: [
    { ...base, ejecucionId: 'propia-' + tenants[0], triggerId: triggers[0], clienteId: clientes[0] },
    { ...base, ejecucionId: 'trigger-ajeno-' + tenants[0], triggerId: triggers[1], clienteId: clientes[0] },
    { ...base, ejecucionId: 'cliente-ajeno-' + tenants[0], triggerId: triggers[0], clienteId: clientes[1] },
    { ...base, tenantId: tenants[1], ejecucionId: 'otra-' + tenants[1], triggerId: triggers[1], clienteId: clientes[1] },
  ] });
  vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'fixture', tenantId: tenants[0], role: 'admin', isActive: true } as never);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    if (verified) {
      const where = { tenantId: { in: tenants } };
      await db.triggerEjecucion.deleteMany({ where });
      await db.eventoLealtadOutbox.deleteMany({ where });
      await db.webhookLealtad.deleteMany({ where });
      await db.triggerAutomatizacion.deleteMany({ where });
      await db.cliente.deleteMany({ where });
      await db.tenant.deleteMany({ where });
    }
  } finally { await db?.$disconnect(); }
});

describe('observabilidad real en PostgreSQL desechable', () => {
  it('no expone ejecuciones con FK ajena ni errores o secretos aunque existan filas corruptas', async () => {
    const res = await getEjecucionesTriggerAction();
    expect(res).toMatchObject({ success: true, data: [{ ejecucionId: 'propia-' + tenants[0],
      clienteId: clientes[0], estado: 'FALLIDO', error: 'La ejecución falló' }] });
    expect(JSON.stringify(res)).not.toContain('error privado');
    expect(JSON.stringify(res)).not.toContain('fixture@example.test');
    const webhooks = await getWebhooksAction();
    expect(webhooks).toMatchObject({ success: true, data: [{
      tenantId: tenants[0], url: 'https://example.invalid', entregaHabilitada: false,
    }] });
    expect(JSON.stringify(webhooks)).not.toContain('fixture-sintetico');
    expect(JSON.stringify(webhooks)).not.toContain('token-fixture');
  });

  it('muestra solo contadores propios y distingue simulación de entrega', async () => {
    vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', 'false');
    expect(await getEstadoAutomatizacionAction()).toMatchObject({ success: true,
      data: { retenidos: 1, simulados: 0, entregaHabilitada: false } });
    expect(await simularEventoRetenidoAction(id)).toMatchObject({ success: false });
    vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', 'true');
    expect(await simularEventoRetenidoAction(id)).toMatchObject({ success: true, data: { nuevo: true } });
    expect(await simularEventoRetenidoAction(id)).toMatchObject({ success: true, data: { nuevo: false } });
    expect(await getEstadoAutomatizacionAction()).toMatchObject({ success: true,
      data: { retenidos: 0, simulados: 1, entregaHabilitada: false } });
    expect(await db.eventoLealtadOutbox.findMany({ where: { tenantId: tenants[1] } }))
      .toEqual([expect.objectContaining({ estado: 'RETENIDO', simuladoEn: null })]);
  });
});
