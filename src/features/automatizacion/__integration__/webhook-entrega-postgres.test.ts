import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { encolarEntregasCrm } from '../services/webhook-encolar';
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
  const { PrismaClient } = await import('@/generated/prisma');
  db = new PrismaClient();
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
  await db.destinoWebhookCrm.create({ data: { ...destino, destinoId: 'posterior', aprobadoEn: new Date(ahora.getTime() + 1) } });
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
