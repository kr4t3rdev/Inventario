import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { encolarEntregasCrm } from '../services/webhook-encolar';
import { reclamarEntregaCrm } from '../services/webhook-lease';
import { finalizarEntregaCrm } from '../services/webhook-finalizar';
import { claveEntrega } from '../services/webhook-v1-seguridad';

assertDisposableDatabase(process.env);
let db: PrismaClient;
const tenantId = crypto.randomUUID(), ajeno = crypto.randomUUID();
const ahora = new Date('2026-12-14T08:00:00Z');
const input = { tenantId, clienteId: 'fixture', referenciaId: 'venta-fixture', tipo: 'COMPRA_COMPLETADA' as const,
  datos: { totalCentavos: 500 }, ahora };
const evento = crearEventoLealtad(input), eventoAjeno = crearEventoLealtad({ ...input, tenantId: ajeno });
const destino = { tenantId, destinoId: 'd1', url: 'https://receiver.example.com/hook',
  secretRef: 'fixture_ref', eventos: ['COMPRA_COMPLETADA'], aprobadoPor: 'operator-fixture', aprobadoEn: new Date(0), activo: true };

beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  await db.tenant.createMany({ data: [tenantId, ajeno].map(tenantId => ({ tenantId, nombre: 'Webhook fixture' })) });
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, input)));
  await runWithTenantContext(ajeno, () => db.$transaction(tx => retenerEventoLealtad(tx, { ...input, tenantId: ajeno })));
});
afterAll(async () => { vi.unstubAllEnvs(); await db?.$disconnect(); });

it('destino por defecto apagado, aprobación previa y FK de ambos lados; identidad concurrente única', async () => {
  const { activo: _activo, aprobadoPor: _actor, aprobadoEn: _fecha, ...base } = destino;
  expect(await db.destinoWebhookCrm.create({ data: { ...base, destinoId: 'inactivo' } })).toMatchObject({ activo: false });
  await expect(db.destinoWebhookCrm.create({ data: { ...base, destinoId: 'sin-aprobacion', activo: true } })).rejects.toThrow();
  await expect(db.destinoWebhookCrm.create({ data: { ...destino, destinoId: 'otro-evento', eventos: ['NO_APROBADO'] } })).rejects.toThrow();
  await db.destinoWebhookCrm.create({ data: destino });
  await db.destinoWebhookCrm.create({ data: { ...destino, tenantId: ajeno, destinoId: 'ajeno' } });
  await db.destinoWebhookCrm.create({ data: { ...destino, destinoId: 'posterior', aprobadoEn: new Date(ahora.getTime() + 600_000) } });
  const row = { tenantId, destinoId: 'd1', eventoId: evento.id, id: claveEntrega(tenantId, 'd1', evento.id), proximoIntento: ahora };
  await expect(db.entregaWebhookCrm.create({ data: { ...row, destinoId: 'ajeno' } })).rejects.toThrow();
  await expect(db.entregaWebhookCrm.create({ data: { ...row, eventoId: eventoAjeno.id } })).rejects.toThrow();
  await expect(db.entregaWebhookCrm.create({ data: { ...row, estado: 'EN_PROCESO', intentos: 1 } })).rejects.toThrow();
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  const encolar = () => runWithTenantContext(tenantId, () => db.$transaction(tx => encolarEntregasCrm(tx, { tenantId, eventoId: evento.id, ahora }, true)));
  expect((await Promise.all([encolar(), encolar()])).sort()).toEqual([0, 1]);
  expect(await db.entregaWebhookCrm.findMany({ where: { tenantId } })).toMatchObject([{ ...row, estado: 'PENDIENTE', intentos: 0 }]);
  expect(await db.entregaWebhookCrm.count({ where: { tenantId: ajeno } })).toBe(0);
});

it('lease único concurrente por destino FIFO, recuperación y terminal tras sexto intento', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  const segundo = { ...input, referenciaId: 'venta-fixture-2', ahora: new Date(ahora.getTime() + 1000) };
  await runWithTenantContext(tenantId, () => db.$transaction(tx => retenerEventoLealtad(tx, segundo)));
  const evento2 = crearEventoLealtad(segundo);
  const instante = new Date(ahora.getTime() + 2000);
  await runWithTenantContext(tenantId, () => db.$transaction(tx => encolarEntregasCrm(tx, { tenantId, eventoId: evento2.id, ahora: instante }, true)));
  const claim = (fecha: Date) => runWithTenantContext(tenantId, () => db.$transaction(tx => reclamarEntregaCrm(tx, tenantId, fecha, true)));
  const resultados = await Promise.all([claim(instante), claim(instante)]);
  const primero = resultados.find(Boolean)!;
  expect(resultados.filter(Boolean)).toHaveLength(1);
  expect(primero).toMatchObject({ eventoId: evento.id, intentos: 1, leaseVence: new Date(instante.getTime() + 30_000) });
  expect(await claim(instante)).toBeNull();
  const recuperado = await claim(new Date(instante.getTime() + 30_001));
  expect(recuperado).toMatchObject({ id: primero.id, intentos: 2 });
  expect(recuperado?.leaseToken).not.toBe(primero.leaseToken);
  await db.entregaWebhookCrm.update({ where: { tenantId_id: { tenantId, id: primero.id } }, data: { intentos: 6 } });
  const ultimo = new Date(instante.getTime() + 60_002);
  expect(await claim(ultimo)).toMatchObject({ eventoId: evento2.id, intentos: 1 });
  expect(await db.entregaWebhookCrm.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: primero.id } } }))
    .toMatchObject({ estado: 'FALLO_TERMINAL', motivo: 'LEASE_AGOTADO', terminalEn: ultimo, leaseToken: null, leaseVence: null });
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false');
  expect(await claim(ultimo)).toBeNull();
});

it('CAS del lease no acepta token viejo y reintento respeta fecha; éxito libera destino', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  const fila = await db.entregaWebhookCrm.findFirstOrThrow({ where: { tenantId, estado: 'EN_PROCESO' } });
  const fecha = new Date(fila.leaseVence!.getTime() - 1000);
  const finalizar = (extra: Partial<Parameters<typeof finalizarEntregaCrm>[1]>) =>
    runWithTenantContext(tenantId, () => db.$transaction(tx => finalizarEntregaCrm(tx, {
      tenantId, id: fila.id, leaseToken: fila.leaseToken!, intento: fila.intentos, ahora: fecha, jitter: 0.5, ...extra,
    })));
  expect(await finalizar({ leaseToken: 'viejo', status: 200 })).toBe(false);
  expect(await finalizar({ ahora: fila.leaseVence!, status: 200 })).toBe(false);
  expect(await finalizar({ status: 429, retryAfter: '120' })).toBe(true);
  const due = new Date(fecha.getTime() + 120_000);
  expect(await db.entregaWebhookCrm.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: fila.id } } })).toMatchObject({
    estado: 'REINTENTO', intentos: 1, proximoIntento: due, leaseToken: null, ultimoStatus: 429,
  });
  const claim = (ahora: Date) => runWithTenantContext(tenantId, () => db.$transaction(tx => reclamarEntregaCrm(tx, tenantId, ahora, true)));
  expect(await claim(new Date(due.getTime() - 1))).toBeNull();
  const nuevo = await claim(due);
  expect(nuevo).toMatchObject({ id: fila.id, intentos: 2 });
  expect(await finalizar({ ahora: due, status: 200 })).toBe(false);
  expect(await finalizar({ ahora: due, leaseToken: nuevo!.leaseToken, intento: nuevo!.intentos, status: 204 })).toBe(true);
  expect(await db.entregaWebhookCrm.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: fila.id } } })).toMatchObject({
    estado: 'ENVIADO', intentos: 2, enviadoEn: due, leaseToken: null, leaseVence: null, ultimoStatus: 204,
  });
});
