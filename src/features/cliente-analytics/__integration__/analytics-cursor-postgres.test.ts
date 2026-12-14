import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { convertirVentanaAnalytics } from '../jobs/analytics-ventana-cursor';
import { reclamarAnalytics } from '../jobs/analytics-cursor-lease';

assertDisposableDatabase(process.env);
let db: PrismaClient;
const tenantId = crypto.randomUUID(), ajeno = crypto.randomUUID();
const ahora = new Date('2026-12-14T08:00:00Z'), ventana = convertirVentanaAnalytics(ahora)!;
beforeAll(async () => {
  const { PrismaClient } = await import('@/generated/prisma');
  db = new PrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  await db.tenant.createMany({ data: [tenantId, ajeno].map(tenantId => ({ tenantId, nombre: 'Analytics cursor fixture' })) });
});
afterAll(async () => { vi.unstubAllEnvs(); await db?.$disconnect(); });

it('un lease por empresa; historial de olvidos acotado a 3, alerta y nueva jornada', async () => {
  vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', 'true');
  const reclamar = (fecha: Date, id = tenantId) => runWithTenantContext(id, () => db.$transaction(tx =>
    reclamarAnalytics(tx, id, convertirVentanaAnalytics(fecha) ?? ventana, fecha)));
  expect(await reclamar(new Date('2026-12-14T10:00:00Z'))).toBeNull();
  expect(await db.analyticsCronCursor.count({ where: { tenantId } })).toBe(0);
  const concursantes = await Promise.all([reclamar(ahora), reclamar(ahora)]);
  expect(concursantes.filter(Boolean)).toHaveLength(1);
  const primero = concursantes.find(Boolean)!;
  expect(primero).toMatchObject({ tenantId, jornada: ventana.jornada, intento: 1, leaseVence: new Date(ahora.getTime() + 45000) });
  expect(await reclamar(ahora)).toBeNull();
  const segundo = await reclamar(new Date(ahora.getTime() + 45001));
  expect(segundo).toMatchObject({ intento: 2 });
  const tercero = await reclamar(new Date(ahora.getTime() + 90002));
  expect(tercero).toMatchObject({ intento: 3 });
  expect(await reclamar(new Date(ahora.getTime() + 135003))).toBeNull();
  expect(await db.analyticsCronCursor.findUniqueOrThrow({ where: { tenantId } })).toMatchObject({
    jornada: ventana.jornada, estado: 'AGOTADO', intentos: 3, fallosConsecutivos: 3, alertaPendiente: true, leaseToken: null,
  });
  expect(await db.analyticsCronEjecucion.findMany({ where: { tenantId }, orderBy: { intento: 'asc' } })).toMatchObject([
    { intento: 1, estado: 'EXPIRADO' }, { intento: 2, estado: 'EXPIRADO' }, { intento: 3, estado: 'EXPIRADO' },
  ]);
  const siguiente = new Date('2026-12-15T08:00:00Z');
  expect(await reclamar(siguiente)).toMatchObject({ jornada: '2026-12-15', intento: 1 });
  expect(await db.analyticsCronEjecucion.count({ where: { tenantId } })).toBe(4);
  expect(await db.analyticsCronCursor.count({ where: { tenantId: ajeno } })).toBe(0);
  vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', 'false');
  expect(await reclamar(siguiente, ajeno)).toBeNull();
  expect(await db.analyticsCronCursor.count({ where: { tenantId: ajeno } })).toBe(0);
});
