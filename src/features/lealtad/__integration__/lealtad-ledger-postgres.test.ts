import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { otorgarPuntosPorVenta } from '../services/lealtad-ledger-service';

assertDisposableDatabase(process.env);
let prisma: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID();
const pvId = crypto.randomUUID();
const programaId = crypto.randomUUID();
const clientes = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];

async function venta(clienteId: string, total = 1000) {
  return prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total } });
}

async function concurrentes(ventas: Awaited<ReturnType<typeof venta>>[]) {
  let participantes = 0;
  let liberar!: () => void;
  const barrera = new Promise<void>((resolve) => { liberar = resolve; });
  return Promise.all(ventas.map((v) => prisma.$transaction(async (tx) => {
    if (++participantes === ventas.length) liberar();
    await barrera;
    return otorgarPuntosPorVenta(tx, { tenantId, clienteId: v.clienteId!, ventaId: v.ventaId });
  }, { timeout: 15_000 })));
}

async function comprobar(clienteId: string, saldo: number, saldos: number[]) {
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: saldo, puntosGanados: saldo });
  const historial = await prisma.historialPuntos.findMany({ where: { tenantId, clienteId }, orderBy: { saldoAcumulado: 'asc' } });
  expect(historial.map((h) => h.saldoAcumulado)).toEqual(saldos);
  expect(historial.reduce((suma, h) => suma + h.puntos, 0)).toBe(saldo);
}

describe('ledger de lealtad en PostgreSQL desechable', () => {
  beforeAll(async () => {
    const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
    prisma = createPrismaClient();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    await prisma.tenant.create({ data: { tenantId, nombre: 'CRM points test' } });
    await prisma.puntoDeVenta.create({ data: { pvId, tenantId, nombre: 'Caja test' } });
    await prisma.cliente.createMany({ data: clientes.map((clienteId) => ({ clienteId, tenantId, nombre: 'Cliente test' })) });
    await prisma.programaLealtad.create({ data: { tenantId, programaId, nombre: 'Puntos test', puntosPorPeso: 1 } });
  });

  afterAll(async () => {
    try {
      if (verified) {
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

  it('dos ventas distintas dan de alta un único perfil y no pierden saldo', async () => {
    const clienteId = clientes[0];
    const resultados = await concurrentes(await Promise.all([venta(clienteId), venta(clienteId)]));
    expect(resultados.map((r) => r.motivo)).toEqual(['OK', 'OK']);
    await comprobar(clienteId, 20, [10, 20]);
  });

  it('dos nuevas ventas al perfil existente mantienen snapshots coherentes', async () => {
    const clienteId = clientes[1];
    await concurrentes([await venta(clienteId)]);
    await concurrentes(await Promise.all([venta(clienteId), venta(clienteId)]));
    await comprobar(clienteId, 30, [10, 20, 30]);
  });

  it('replay concurrente de la misma venta solo otorga una vez', async () => {
    const clienteId = clientes[2];
    const v = await venta(clienteId);
    const resultados = await concurrentes([v, v]);
    expect(resultados.map((r) => r.motivo).sort()).toEqual(['OK', 'Ya procesado']);
    await comprobar(clienteId, 10, [10]);
    expect(await prisma.historialPuntos.count({ where: { tenantId, idempotenciaKey: `COMPRA-${v.ventaId}` } })).toBe(1);
  });

  it('crear ventas concurrentes con FK al mismo cliente y otorgar no interbloquea', async () => {
    const clienteId = clientes[3];
    let participantes = 0;
    let liberar!: () => void;
    const barrera = new Promise<void>((resolve) => { liberar = resolve; });
    const resultados = await Promise.allSettled([1, 2].map(() => prisma.$transaction(async (tx) => {
      const v = await tx.venta.create({ data: { tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 1000 } });
      if (++participantes === 2) liberar();
      await barrera;
      return otorgarPuntosPorVenta(tx, { tenantId, clienteId, ventaId: v.ventaId });
    }, { timeout: 15_000 })));
    expect(resultados.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    await comprobar(clienteId, 20, [10, 20]);
  });

  it('rollback posterior no deja historial ni saldo parcial', async () => {
    const clienteId = clientes[2];
    const v = await venta(clienteId);
    const antes = await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } });
    await expect(prisma.$transaction(async (tx) => {
      await otorgarPuntosPorVenta(tx, { tenantId, clienteId, ventaId: v.ventaId });
      throw new Error('rollback simulado');
    })).rejects.toThrow('rollback simulado');
    expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: antes.saldoPuntos, puntosGanados: antes.puntosGanados });
    expect(await prisma.historialPuntos.count({ where: { tenantId, referenciaId: v.ventaId } })).toBe(0);
  });
});
