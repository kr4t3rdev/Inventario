import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { registrarUsoCupon } from '../services/cupon-reserva';
import { otorgarCashbackPorUso } from '@/features/lealtad/services/cashback-ledger-service';
import { otorgarPuntosPorVenta } from '@/features/lealtad/services/lealtad-ledger-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';
import { retenerEventosCompra } from '@/features/automatizacion/services/outbox-compra';
import { runWithTenantContext } from '@/lib/db/tenant-context';

assertDisposableDatabase(process.env);
let db: PrismaClient;
const tenantId = crypto.randomUUID(), clienteId = crypto.randomUUID(), pvId = crypto.randomUUID();
const programaId = crypto.randomUUID(), cuponId = crypto.randomUUID();
let productoId: string;
beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  await db.tenant.create({ data: { tenantId, nombre: 'Cashback reserva fixture' } });
  await db.cliente.create({ data: { clienteId, tenantId, nombre: 'Fixture' } });
  await db.puntoDeVenta.create({ data: { pvId, tenantId, nombre: 'Fixture' } });
  const categoria = await db.categoria.create({ data: { tenantId, nombre: 'Fixture' } });
  const almacen = await db.almacen.create({ data: { tenantId, nombre: 'Fixture' } });
  const producto = await db.producto.create({ data: { tenantId, nombre: 'Fixture', precioVenta: 500,
    precioCosto: 100, stock: 10, categoriaId: categoria.catId, almacenId: almacen.almacenId } });
  productoId = producto.id;
  await db.programaLealtad.create({ data: { tenantId, programaId, nombre: 'Fixture',
    monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 } });
  await db.cupon.create({ data: { tenantId, cuponId, codigo: 'CASH', tipo: 'CASHBACK_PUNTOS',
    valor: 10, validoDesde: new Date(0), vecesMaximo: 1 } });
});
afterAll(async () => { vi.unstubAllEnvs(); await db?.$disconnect(); });

async function venta(tx: Prisma.TransactionClient) {
  const ventaItemId = crypto.randomUUID();
  const venta = await tx.venta.create({ data: { tenantId, clienteId, puntoDeVentaId: pvId, cantidad: 2, total: 1000,
    items: { create: { id: ventaItemId, productoId, cantidad: 2, precioUnitario: 500, total: 1000 } } } });
  return { tenantId, ventaId: venta.ventaId, cuponId, clienteId, canal: 'POS', descuentoAplicado: 0,
    cashback: { programaId, moneda: 'CUP', porcentajeBps: 1000, baseElegibleCentavos: 1000,
      recompensaCentavos: 100, puntos: 100, puntosMinimos: 100, valorCanjeCentavos: 100,
      lineas: [{ ventaItemId, cantidadOriginal: 2, baseElegibleCentavos: 1000 }] } };
}

it('reserva atómica de último cupo, replay exacto y rollback sin modificar importe', async () => {
  vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
  await expect(db.$transaction(async tx => {
    const datos = await venta(tx);
    await registrarUsoCupon(tx, datos, () => true);
    await otorgarPuntosPorVenta(tx, datos);
    await otorgarCashbackPorUso(tx, { tenantId, clienteId, ventaId: datos.ventaId });
    await runWithTenantContext(tenantId, () => retenerEventosCompra(tx, { tenantId, clienteId, ventaId: datos.ventaId }, true));
    throw new Error('rollback fixture');
  })).rejects.toThrow('rollback fixture');
  expect(await db.venta.count({ where: { tenantId } })).toBe(0);
  expect(await db.cuponUso.count({ where: { tenantId } })).toBe(0);
  expect(await db.historialPuntos.count({ where: { tenantId } })).toBe(0);
  expect(await db.eventoLealtadOutbox.count({ where: { tenantId } })).toBe(0);
  expect(await db.clienteLealtad.count({ where: { tenantId } })).toBe(0);
  expect(await db.cupon.findUniqueOrThrow({ where: { cuponId } })).toMatchObject({ vecesUsado: 0 });
  let participantes = 0, liberar!: () => void;
  const barrera = new Promise<void>(resolve => { liberar = resolve; });
  const resultados = await Promise.allSettled([1, 2].map(() => db.$transaction(async tx => {
    const datos = await venta(tx);
    if (++participantes === 2) liberar();
    await barrera;
    await registrarUsoCupon(tx, datos, () => true);
    await otorgarPuntosPorVenta(tx, datos);
    await otorgarCashbackPorUso(tx, { tenantId, clienteId, ventaId: datos.ventaId });
    await runWithTenantContext(tenantId, () => retenerEventosCompra(tx, { tenantId, clienteId, ventaId: datos.ventaId }, true));
    return datos;
  }, { timeout: 15_000 })));
  const exitos = resultados.filter(r => r.status === 'fulfilled');
  expect(exitos).toHaveLength(1);
  expect(resultados.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'CUPON_INVALIDO' } });
  const datos = exitos[0].value;
  expect(await db.$transaction(tx => registrarUsoCupon(tx, datos, () => true))).toBe(false);
  expect(await db.venta.findUniqueOrThrow({ where: { ventaId: datos.ventaId } })).toMatchObject({ total: 1000 });
  expect(await db.venta.count({ where: { tenantId } })).toBe(1);
  const movimientos = await db.historialPuntos.findMany({ where: { tenantId, clienteId }, orderBy: { tipo: 'asc' } });
  expect(movimientos).toMatchObject([{ tipo: 'CASHBACK', puntos: 100, saldoAcumulado: 110 },
    { tipo: 'COMPRA', puntos: 10, saldoAcumulado: 10 }]);
  expect(await db.clienteLealtad.findFirst({ where: { tenantId, clienteId } })).toMatchObject({
    saldoPuntos: 110, puntosGanados: 110, programaId,
  });
  // El programa puede cambiar después de la compra; un replay no vuelve a calcular ni duplicar.
  await db.programaLealtad.update({ where: { tenantId, programaId }, data: { valorCanje: 500 } });
  expect(await db.$transaction(tx => otorgarCashbackPorUso(tx, { tenantId, clienteId, ventaId: datos.ventaId }))).toMatchObject({
    puntos: 100, historialId: movimientos[0].historialId,
  });
  expect(await db.historialPuntos.count({ where: { tenantId } })).toBe(2);
  expect(await db.cuponUso.findMany({ where: { tenantId }, include: { cashbackLineas: true } })).toMatchObject([
    { descuentoAplicado: 0, cashbackPuntos: 100, cashbackLineas: datos.cashback.lineas },
  ]);
  expect(await db.eventoLealtadOutbox.findMany({ where: { tenantId, tipo: 'cashback_acumulado' } })).toMatchObject([
    { referenciaId: movimientos[0].historialId, estado: 'RETENIDO', datos: { puntos: 100, recompensaCentavos: 100, moneda: 'CUP' } },
  ]);
  expect(await db.eventoLealtadOutbox.count({ where: { tenantId, tipo: 'cupon_redimido' } })).toBe(0);
  const parcial = () => db.$transaction(async tx => {
    // El writer fiscal adquiere el mismo lock de venta antes de registrar la devolución.
    await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "tenantId" = ${tenantId} AND "ventaId" = ${datos.ventaId} FOR UPDATE`;
    const devolucion = await tx.devolucionVenta.create({ data: { tenantId, ventaId: datos.ventaId, subtotal: 500,
      descuento: 0, total: 500, createdById: 'fixture', items: { create: { productoId,
        ventaItemId: datos.cashback.lineas[0].ventaItemId, cantidad: 1, precioUnitario: 500, total: 500,
        costoUnitarioDevolucion: 100, tipoUbicacion: 'punto_venta', ubicacionId: pvId } } } });
    const input = { tenantId, ventaId: datos.ventaId, origen: 'DEVOLUCION' as const, devolucionId: devolucion.devolucionId };
    await runWithTenantContext(tenantId, () => revertirPuntosDeCompra(tx, input, true));
    return input;
  }, { timeout: 15000 });
  const devoluciones = await Promise.all([parcial(), parcial()]);
  expect(await db.$transaction(tx => runWithTenantContext(tenantId, () => revertirPuntosDeCompra(tx, devoluciones[0], true)))).toBe(0);
  const reversos = await db.historialPuntos.findMany({ where: { tenantId, tipo: 'REVERSO_CASHBACK' } });
  expect(reversos.map(m => m.puntos)).toEqual([-50, -50]);
  expect(await db.clienteLealtad.findFirst({ where: { tenantId, clienteId } })).toMatchObject({ saldoPuntos: 0, puntosGanados: 110 });
  expect(await db.eventoLealtadOutbox.findMany({ where: { tenantId, tipo: 'cashback_revertido' } })).toMatchObject([
    { estado: 'RETENIDO', datos: { puntos: -50, moneda: 'CUP' } }, { estado: 'RETENIDO', datos: { puntos: -50, moneda: 'CUP' } },
  ]);
  expect(await db.cupon.findUniqueOrThrow({ where: { cuponId } })).toMatchObject({ vecesUsado: 1 });
});
