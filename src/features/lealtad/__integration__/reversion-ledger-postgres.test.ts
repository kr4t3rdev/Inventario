import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { otorgarPuntosPorVenta } from '../services/lealtad-ledger-service';
import { revertirPuntosDeCompra } from '../services/reversion-ledger';

assertDisposableDatabase(process.env);
let prisma: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID(), pvId = crypto.randomUUID(), programaId = crypto.randomUUID();
const clientes = [crypto.randomUUID(), crypto.randomUUID()];
beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  prisma = createPrismaClient();
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  await prisma.tenant.create({ data: { tenantId, nombre: 'Reversión test' } });
  await prisma.puntoDeVenta.create({ data: { pvId, tenantId, nombre: 'Caja test' } });
  await prisma.cliente.createMany({ data: clientes.map(clienteId => ({ tenantId, clienteId, nombre: 'Cliente test' })) });
  await prisma.programaLealtad.create({ data: { tenantId, programaId, nombre: 'Programa test', puntosPorPeso: 1 } });
});
afterAll(async () => {
  try {
    if (verified) {
      await prisma.devolucionVenta.deleteMany({ where: { tenantId } });
      await prisma.historialPuntos.deleteMany({ where: { tenantId } });
      await prisma.clienteLealtad.deleteMany({ where: { tenantId } });
      await prisma.venta.deleteMany({ where: { tenantId } });
      await prisma.programaLealtad.deleteMany({ where: { tenantId } });
      await prisma.cliente.deleteMany({ where: { tenantId } });
      await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { tenantId } });
    }
  } finally { await prisma?.$disconnect(); }
});
async function compra(clienteId: string, total = 700) {
  const v = await prisma.venta.create({ data: { tenantId, clienteId, puntoDeVentaId: pvId, cantidad: 1, total } });
  await prisma.$transaction(tx => otorgarPuntosPorVenta(tx, { tenantId, clienteId, ventaId: v.ventaId }));
  return v.ventaId;
}
async function devolucion(ventaId: string, total: number, fail = false) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "tenantId"=${tenantId} AND "ventaId"=${ventaId} FOR UPDATE`;
    const d = await tx.devolucionVenta.create({ data: { tenantId, ventaId, subtotal: total, descuento: 0, total, createdById: 'synthetic' } });
    const puntos = await revertirPuntosDeCompra(tx, { tenantId, ventaId, origen: 'DEVOLUCION', devolucionId: d.devolucionId });
    if (fail) throw new Error('rollback simulado');
    return { puntos, devolucionId: d.devolucionId };
  }, { timeout: 15000 });
}
it('parciales concurrentes, replay, saldo negativo, compensación posterior y ajuste final', async () => {
  const clienteId = clientes[0];
  const ventaId = await compra(clienteId);
  await prisma.$transaction(async tx => {
    await tx.historialPuntos.create({ data: { tenantId, clienteId, programaId, puntos: -6, tipo: 'CANJE', saldoAcumulado: 1 } });
    await tx.clienteLealtad.update({ where: { clienteId, tenantId }, data: { saldoPuntos: 1, puntosCanjeados: 6 } });
  });
  const parciales = await Promise.all([devolucion(ventaId, 233), devolucion(ventaId, 233)]);
  expect(parciales.map(p => p.puntos)).toEqual([2, 2]);
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: -3, puntosGanados: 7, puntosCanjeados: 6 });
  expect(await prisma.$transaction(tx => revertirPuntosDeCompra(tx, { tenantId, ventaId, origen: 'DEVOLUCION', devolucionId: parciales[0].devolucionId }))).toBe(0);
  expect((await devolucion(ventaId, 234)).puntos).toBe(3);
  await compra(clienteId, 800);
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: 2, puntosGanados: 15 });
  expect(await prisma.historialPuntos.count({ where: { tenantId, tipo: 'REVERSO_COMPRA', referenciaId: ventaId } })).toBe(3);
});
it('rollback de devolución no toca saldo ni historial; anulación revierte exactamente el crédito', async () => {
  const clienteId = clientes[1];
  const ventaId = await compra(clienteId);
  await expect(devolucion(ventaId, 300, true)).rejects.toThrow('rollback simulado');
  expect(await prisma.devolucionVenta.count({ where: { tenantId, ventaId } })).toBe(0);
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: 7 });
  await prisma.$transaction(async tx => {
    await tx.venta.update({ where: { tenantId, ventaId }, data: { estado: 'ANULADA', deletedAt: new Date() } });
    expect(await revertirPuntosDeCompra(tx, { tenantId, ventaId, origen: 'ANULACION' })).toBe(7);
  });
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: 0, puntosGanados: 7 });
  expect(await prisma.historialPuntos.count({ where: { tenantId, tipo: 'REVERSO_COMPRA', referenciaId: ventaId } })).toBe(1);
});

it.each([700, 300])('no acredita retroactivamente una venta con devolución previa de %i centavos', async total => {
  const clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: 'Cliente devolución previa' } })).clienteId;
  await prisma.programaLealtad.update({ where: { programaId }, data: { activo: false } });
  const v = await prisma.venta.create({ data: { tenantId, clienteId, puntoDeVentaId: pvId, cantidad: 1, total: 700 } });
  expect(await prisma.$transaction(tx => otorgarPuntosPorVenta(tx, { tenantId, clienteId, ventaId: v.ventaId }))).toMatchObject({ puntos: 0 });
  await prisma.programaLealtad.update({ where: { programaId }, data: { activo: true } });
  expect((await devolucion(v.ventaId, total)).puntos).toBe(0);
  const tardio = await prisma.$transaction(tx => otorgarPuntosPorVenta(tx, { tenantId, clienteId, ventaId: v.ventaId }));
  expect(tardio.puntos).toBe(0);
  expect(await prisma.historialPuntos.count({ where: { tenantId, clienteId } })).toBe(0);
  expect(await prisma.clienteLealtad.findUnique({ where: { clienteId } })).toBeNull();
});
