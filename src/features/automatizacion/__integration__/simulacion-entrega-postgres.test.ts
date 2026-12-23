import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { simularEventoRetenido } from '../services/outbox-simulacion';
import { procesarEntregaCrm } from '../services/webhook-worker';
import { encolarEntregasCrm } from '../services/webhook-encolar';

assertDisposableDatabase(process.env);
const tenantId = crypto.randomUUID(), destinoId = 'qa-destino', ahora = new Date(Date.now() - 1000);
let db: PrismaClient, verificado = false;
beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verificado = true;
  await db.tenant.create({ data: { tenantId, nombre: 'QA simulación y entrega' } });
  await db.tenantLicense.create({ data: { tenantId, inicio: new Date(0), expiracion: new Date(Date.now() + 86400000), features: { 'automatizacion-webhooks': true } } });
  await db.destinoWebhookCrm.create({ data: { tenantId, destinoId, url: 'https://receiver.example.com/crm', secretRef: 'qa_fixture',
    activo: true, aprobadoPor: 'qa', aprobadoEn: new Date(0), eventos: ['COMPRA_COMPLETADA'] } });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    if (verificado) {
      await db.entregaWebhookCrm.deleteMany({ where: { tenantId } });
      await db.eventoLealtadOutbox.deleteMany({ where: { tenantId } });
      await db.destinoWebhookCrm.deleteMany({ where: { tenantId } });
      await db.tenantLicense.deleteMany({ where: { tenantId } });
      await db.tenant.delete({ where: { tenantId } });
    }
  } finally { await db?.$disconnect(); }
});

it('TLA #40: una simulación no invalida una entrega real ya encolada', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  vi.stubEnv('CRM_LOYALTY_SIMULATION_ENABLED', 'true');
  const evento = { tenantId, clienteId: 'qa-cliente', referenciaId: 'qa-venta', tipo: 'COMPRA_COMPLETADA' as const, datos: { totalCentavos: 500 }, ahora };
  const id = crearEventoLealtad(evento).id;
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, evento)));
  expect(await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, eventoId: id } })).toMatchObject({ estado: 'PENDIENTE' });
  const [simulacion] = await Promise.allSettled([runWithTenantContext(tenantId, () => db.$transaction(tx => simularEventoRetenido(tx, { tenantId, id, ahora: new Date() })))]);
  const enviar = vi.fn(async () => ({ status: 204 }));
  const estado = await procesarEntregaCrm(db, tenantId, true, { resolverSecreto: async () => Buffer.alloc(32, 1), enviar });
  const entrega = await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, eventoId: id } });
  expect({ simulacion: simulacion.status, estado, persistido: entrega.estado, envios: enviar.mock.calls.length }).toEqual({
    simulacion: 'rejected', estado: 'ENVIADO', persistido: 'ENVIADO', envios: 1,
  });
  expect(await db.eventoLealtadOutbox.findFirstOrThrow({ where: { tenantId, id } })).toMatchObject({ estado: 'RETENIDO', simuladoEn: null });
});

it('simular y encolar concurrentemente no dejan entrega sobre evento simulado', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false');
  const evento = { tenantId, clienteId: 'qa-cliente', referenciaId: 'qa-carrera', tipo: 'COMPRA_COMPLETADA' as const, datos: { totalCentavos: 500 }, ahora };
  const id = crearEventoLealtad(evento).id;
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, evento)));
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  let participantes = 0, liberar!: () => void;
  const barrera = new Promise<void>(resolve => { liberar = resolve; });
  const competir = (simular: boolean) => runWithTenantContext(tenantId, () => db.$transaction(async tx => {
    if (++participantes === 2) liberar();
    await barrera;
    return simular ? simularEventoRetenido(tx, { tenantId, id, ahora: new Date() }) :
      encolarEntregasCrm(tx, { tenantId, eventoId: id, ahora: new Date() }, true);
  }, { timeout: 15000 }));
  const [simulacion, encolado] = await Promise.allSettled([competir(true), competir(false)]);
  const fila = await db.eventoLealtadOutbox.findFirstOrThrow({ where: { tenantId, id } });
  const entregas = await db.entregaWebhookCrm.count({ where: { tenantId, eventoId: id } });
  if (fila.estado === 'SIMULADO') {
    expect(entregas).toBe(0);
    expect(simulacion).toEqual({ status: 'fulfilled', value: true });
    expect(encolado).toEqual({ status: 'fulfilled', value: 0 });
  } else {
    expect(fila.estado).toBe('RETENIDO');
    expect(entregas).toBe(1);
    expect(simulacion.status).toBe('rejected');
    expect(encolado).toEqual({ status: 'fulfilled', value: 1 });
  }
});
