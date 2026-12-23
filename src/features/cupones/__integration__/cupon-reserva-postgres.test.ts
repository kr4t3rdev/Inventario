import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { registrarUsoCupon, type ReservaCupon } from '../services/cupon-reserva';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';

assertDisposableDatabase(process.env);
let prisma: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID();
const pvId = crypto.randomUUID();
const clientes = [crypto.randomUUID(), crypto.randomUUID()];

async function crearCupon(limites: { vecesMaximo?: number; vecesPorCliente?: number } = {}) {
  const cupon = await prisma.cupon.create({ data: {
    tenantId, codigo: crypto.randomUUID(), tipo: 'FIJO', valor: 100,
    validoDesde: new Date('2020-01-01'), ...limites,
  } });
  return cupon.cuponId;
}

async function crearVenta(tx: Prisma.TransactionClient, clienteId: string) {
  return tx.venta.create({ data: {
    tenantId, puntoDeVentaId: pvId, clienteId, cantidad: 1, total: 900, descuento: 100,
  } });
}

function reserva(cuponId: string, ventaId: string, clienteId: string): ReservaCupon {
  return { cuponId, tenantId, ventaId, clienteId, descuentoAplicado: 100, canal: 'POS' };
}

const verificar = () => true;

async function comprobarCupo(cuponId: string, compradores: string[]) {
  const antes = await prisma.venta.count({ where: { tenantId } });
  let participantes = 0;
  let liberar!: () => void;
  const barrera = new Promise<void>((resolve) => { liberar = resolve; });
  const resultados = await Promise.allSettled(compradores.map((clienteId) =>
    prisma.$transaction(async (tx) => {
      const venta = await crearVenta(tx, clienteId);
      if (++participantes === compradores.length) liberar();
      await barrera;
      return registrarUsoCupon(tx, reserva(cuponId, venta.ventaId, clienteId), verificar);
    }, { timeout: 15_000 }),
  ));
  expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const rechazo = resultados.find((r) => r.status === 'rejected');
  expect(rechazo).toMatchObject({ status: 'rejected', reason: { code: 'CUPON_INVALIDO' } });
  expect(await prisma.cuponUso.count({ where: { tenantId, cuponId } })).toBe(1);
  expect(await prisma.cupon.findUniqueOrThrow({ where: { cuponId } })).toMatchObject({ vecesUsado: 1 });
  expect(await prisma.venta.count({ where: { tenantId } })).toBe(antes + 1);
}

describe('reserva de cupón en PostgreSQL desechable', () => {
  beforeAll(async () => {
    const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
    prisma = createPrismaClient();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    await prisma.tenant.create({ data: { tenantId, nombre: 'CRM test' } });
    await prisma.puntoDeVenta.create({ data: { pvId, tenantId, nombre: 'Caja test' } });
    await prisma.cliente.createMany({ data: clientes.map((clienteId) => ({ clienteId, tenantId, nombre: 'Cliente test' })) });
  });

  afterAll(async () => {
    try {
      if (verified) {
        await prisma.cuponUso.deleteMany({ where: { tenantId } });
        await prisma.venta.deleteMany({ where: { tenantId } });
        await prisma.cupon.deleteMany({ where: { tenantId } });
        await prisma.cliente.deleteMany({ where: { tenantId } });
        await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { tenantId } });
      }
    } finally {
      await prisma?.$disconnect();
    }
  });

  it('dos clientes compiten por el último cupo global; solo una venta confirma', async () => {
    await comprobarCupo(await crearCupon({ vecesMaximo: 1 }), clientes);
  });

  it('dos ventas del mismo cliente compiten por su último cupo', async () => {
    await comprobarCupo(await crearCupon({ vecesMaximo: 10, vecesPorCliente: 1 }), [clientes[0], clientes[0]]);
  });

  it('dos replays concurrentes del mismo canje incrementan una sola vez', async () => {
    const cuponId = await crearCupon({ vecesMaximo: 1 });
    const venta = await prisma.$transaction((tx) => crearVenta(tx, clientes[0]));
    const datos = reserva(cuponId, venta.ventaId, clientes[0]);
    const resultados = await Promise.all([1, 2].map(() =>
      prisma.$transaction((tx) => registrarUsoCupon(tx, datos, verificar))));
    expect(resultados.sort()).toEqual([false, true]);
    expect(await prisma.cuponUso.count({ where: { tenantId, cuponId } })).toBe(1);
    expect(await prisma.cupon.findUniqueOrThrow({ where: { cuponId } })).toMatchObject({ vecesUsado: 1 });
  });

  it('fallo posterior al canje revierte venta, uso y contador', async () => {
    const cuponId = await crearCupon({ vecesMaximo: 1 });
    const antes = await prisma.venta.count({ where: { tenantId } });
    await expect(prisma.$transaction(async (tx) => {
      const venta = await crearVenta(tx, clientes[0]);
      await registrarUsoCupon(tx, reserva(cuponId, venta.ventaId, clientes[0]), verificar);
      throw new Error('fallo de factura simulado');
    })).rejects.toThrow('fallo de factura simulado');
    expect(await prisma.venta.count({ where: { tenantId } })).toBe(antes);
    expect(await prisma.cuponUso.count({ where: { tenantId, cuponId } })).toBe(0);
    expect(await prisma.cupon.findUniqueOrThrow({ where: { cuponId } })).toMatchObject({ vecesUsado: 0 });
  });
});
