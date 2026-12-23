import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { procesarEntregaCrm, type DependenciasWorker } from '../services/webhook-worker';
import { verificarWebhookV1 } from '../services/webhook-v1-seguridad';

assertDisposableDatabase(process.env);
const tenantId = crypto.randomUUID(), otroTenant = crypto.randomUUID();
const destinoId = 'fixture-destino', urlAprobada = 'https://receiver.example.com/crm', secretRef = 'fixture_ref';
const secreto = Buffer.from('fixture-no-credencial-real-32-bytes');
let db: PrismaClient, server: Server, port: number;
const efectos = new Set<string>(), intentos: { key: string; body: string; valido: boolean }[] = [];
const cabecera = (x: string | string[] | undefined) => typeof x === 'string' ? x : '';

beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  await db.tenant.createMany({ data: [tenantId, otroTenant].map(tenantId => ({ tenantId, nombre: 'Receiver fixture' })) });
  await db.tenantLicense.createMany({ data: [
    { tenantId, expiracion: new Date(Date.now() + 86400000), features: { 'automatizacion-webhooks': true } },
    { tenantId: otroTenant, expiracion: new Date(Date.now() + 86400000), features: { 'automatizacion-triggers': true } },
  ].map(l => ({ ...l, inicio: new Date(0) })) });
  await db.destinoWebhookCrm.createMany({ data: [tenantId, otroTenant].map(tenantId => ({
    tenantId, destinoId, url: urlAprobada, secretRef, eventos: ['COMPRA_COMPLETADA','cupon_redimido','puntos_acumulados'],
    activo: true, aprobadoPor: 'fixture-operador', aprobadoEn: new Date(0),
  })) });
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks), key = cabecera(req.headers['idempotency-key']);
      const valido = verificarWebhookV1(body, cabecera(req.headers['x-crm-timestamp']), cabecera(req.headers['x-crm-signature']),
        secreto, Math.floor(Date.now()/1000));
      intentos.push({ key, body: body.toString(), valido });
      if (!valido || !/^crm-delivery-v1-[a-f0-9]{64}$/.test(key)) { res.statusCode = 401; return res.end(); }
      const payload = JSON.parse(body.toString()) as { tipo: string };
      if (payload.tipo === 'puntos_acumulados') return; // fixture de timeout, solo loopback
      if (payload.tipo === 'cupon_redimido') { res.statusCode = 422; return res.end(); }
      if (efectos.has(key)) { res.statusCode = 204; return res.end(); }
      efectos.add(key); res.statusCode = 503; res.setHeader('Retry-After', '120'); res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  await db?.$disconnect();
});

const deps: DependenciasWorker = {
  resolverSecreto: async scope => {
    expect(scope).toEqual({ tenantId, destinoId, secretRef });
    return secreto;
  },
  // Adaptador exclusivo del fixture: nunca resuelve ni conecta la URL real del destino.
  enviar: async (url, cuerpo, headers) => {
    expect(url).toBe(urlAprobada);
    const respuesta = await fetch(`http://127.0.0.1:${port}/crm`, {
      method: 'POST', body: new Uint8Array(cuerpo), headers, redirect: 'manual', signal: AbortSignal.timeout(1000),
    });
    return { status: respuesta.status, retryAfter: respuesta.headers.get('retry-after') ?? undefined };
  },
};
const compra = (tenantId: string, referenciaId: string) => ({ tenantId, clienteId: 'fixture-cliente', referenciaId,
  tipo: 'COMPRA_COMPLETADA' as const, datos: { totalCentavos: 500 }, ahora: new Date(Date.now() - 1000) });
const procesar = () => procesarEntregaCrm(db, tenantId, true, deps);

it('evento y cola atómicos, receiver HMAC/dedup con retry real, terminal, timeout y aislamiento', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  await expect(runWithTenantContext(tenantId, () => db.$transaction(async tx => {
    await retenerEventoLealtad(tx, compra(tenantId, 'rollback-fixture'));
    throw new Error('rollback fixture');
  }))).rejects.toThrow('rollback fixture');
  expect(await db.eventoLealtadOutbox.count({ where: { tenantId } })).toBe(0);
  expect(await db.entregaWebhookCrm.count({ where: { tenantId } })).toBe(0);
  const evento = compra(tenantId, 'venta-fixture');
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, evento)));
  await runWithTenantContext(otroTenant, () => db.$transaction(tx => retenerEventoLealtad(tx, compra(otroTenant, 'venta-ajena'))));
  expect(await db.entregaWebhookCrm.count({ where: { tenantId } })).toBe(1);
  expect(await db.entregaWebhookCrm.count({ where: { tenantId: otroTenant } })).toBe(0);
  expect(await procesar()).toBe('REINTENTO');
  const fila = await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId } });
  expect(fila).toMatchObject({ estado: 'REINTENTO', intentos: 1, ultimoStatus: 503 });
  expect(fila.proximoIntento!.getTime()).toBeGreaterThan(Date.now() + 110000);
  expect(await procesar()).toBe('SIN_TRABAJO');
  // Avance de reloj solo en fixture: no esperar el backoff real de dos minutos.
  await db.entregaWebhookCrm.update({ where: { tenantId_id: { tenantId, id: fila.id } }, data: { proximoIntento: new Date(0) } });
  expect(await procesar()).toBe('ENVIADO');
  expect(efectos.size).toBe(1);
  expect(intentos).toHaveLength(2);
  expect(intentos[0]).toEqual(intentos[1]);
  expect(intentos[0].valido).toBe(true);
  expect(intentos[0].body).not.toMatch(/"tenantId"|"clienteId"|"referenciaId"/);
  expect(await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, id: fila.id } })).toMatchObject({ estado: 'ENVIADO', intentos: 2, ultimoStatus: 204 });
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, {
    ...compra(tenantId, 'cupon-fixture'), tipo: 'cupon_redimido', datos: { descuentoCentavos: 10 },
  })));
  expect(await procesar()).toBe('FALLO_TERMINAL');
  expect(await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, estado: 'FALLO_TERMINAL' } })).toMatchObject({ ultimoStatus: 422, motivo: 'HTTP_TERMINAL' });
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, {
    ...compra(tenantId, 'puntos-fixture'), tipo: 'puntos_acumulados', datos: { puntos: 5 },
  })));
  expect(await procesar()).toBe('REINTENTO');
  expect(await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, estado: 'REINTENTO' } })).toMatchObject({ ultimoStatus: null, intentos: 1 });
  expect(intentos).toHaveLength(4);
  expect(intentos.every(i => i.valido)).toBe(true);
});
