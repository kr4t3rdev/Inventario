import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
let db: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID(), ajeno = crypto.randomUUID();
const cuponId = crypto.randomUUID(), programaId = crypto.randomUUID(), programaAjeno = crypto.randomUUID();
beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  await db.tenant.createMany({ data: [tenantId, ajeno].map(tenantId => ({ tenantId, nombre: 'Cashback test' })) });
  await db.programaLealtad.createMany({ data: [
    { tenantId, programaId, nombre: 'Programa', monedaCanje: 'CUP' },
    { tenantId: ajeno, programaId: programaAjeno, nombre: 'Programa ajeno' },
  ] });
  await db.cupon.create({ data: { tenantId, cuponId, codigo: 'TEST', tipo: 'CASHBACK_PUNTOS', valor: 10, validoDesde: new Date(0) } });
});
afterAll(async () => {
  try {
    if (verified) {
      await db.cuponCashbackLinea.deleteMany({ where: { tenantId: { in: [tenantId, ajeno] } } });
      await db.cuponUso.deleteMany({ where: { tenantId } });
      await db.cupon.deleteMany({ where: { tenantId } });
      await db.programaLealtad.deleteMany({ where: { tenantId: { in: [tenantId, ajeno] } } });
      await db.tenant.deleteMany({ where: { tenantId: { in: [tenantId, ajeno] } } });
    }
  } finally { await db?.$disconnect(); }
});
it('persistencia legacy null, snapshot tipado íntegro y FK compuesta impiden mezcla de tenant', async () => {
  const base = { tenantId, cuponId, clienteId: 'synthetic', ventaId: 'synthetic', descuentoAplicado: 0, canal: 'POS' };
  expect(await db.cuponUso.create({ data: { ...base, descuentoAplicado: 100 } })).toMatchObject({ cashbackPuntos: null });
  expect(await db.programaLealtad.findUniqueOrThrow({ where: { programaId: programaAjeno } })).toMatchObject({ monedaCanje: null });
  await expect(db.cuponUso.create({ data: { ...base, cashbackPuntos: 1 } })).rejects.toThrow();
  const beneficio = { cashbackProgramaId: programaId, cashbackMoneda: 'CUP', cashbackPorcentajeBps: 1000,
    cashbackBaseCentavos: 10000, cashbackRecompensaCentavos: 1000, cashbackPuntos: 1000,
    cashbackPuntosMinimos: 100, cashbackValorCanjeCentavos: 100 };
  await expect(db.cuponUso.create({ data: { ...base, ...beneficio, cashbackProgramaId: programaAjeno } })).rejects.toThrow();
  await expect(db.cuponUso.create({ data: { ...base, ...beneficio, descuentoAplicado: 1 } })).rejects.toThrow();
  const uso = await db.cuponUso.create({ data: { ...base, ...beneficio } });
  const linea = { tenantId, usoId: uso.usoId, ventaItemId: 'vi1', cantidadOriginal: 1, baseElegibleCentavos: 10000 };
  await expect(db.cuponCashbackLinea.create({ data: { ...linea, tenantId: ajeno } })).rejects.toThrow();
  await expect(db.cuponCashbackLinea.create({ data: { ...linea, cantidadOriginal: 0 } })).rejects.toThrow();
  expect(await db.cuponCashbackLinea.create({ data: linea })).toMatchObject(linea);
});
