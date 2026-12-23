import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { EstadoVenta } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { ejecutarJobAnalyticsManual } from '../jobs/analytics-manual-job';
import { ejecutarJobAnalyticsNocturno } from '../jobs/analytics-nightly-job';

assertDisposableDatabase(process.env);
const cargaExtendida = process.env.CRM_ANALYTICS_VOLUME_TEST === '1';
const tenants = Array.from({ length: cargaExtendida ? 4 : 3 }, () => crypto.randomUUID());
const tenantsCreados = new Set<string>();
const previousMode = process.env.TENANT_ISOLATION_MODE;
let verified = false;
const suffix = crypto.randomUUID().replaceAll('-', '');
const failTrigger = `basket_fail_${suffix}`;

async function fixture(tenantId: string, nombres = ['A', 'B', 'C']) {
  return withTestTenant(tenantId, async () => {
    await prisma.tenant.create({ data: { tenantId, nombre: 'Basket test' } });
    tenantsCreados.add(tenantId);
    const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'Caja test' } });
    const categoria = await prisma.categoria.create({ data: { tenantId, nombre: 'Cat test' } });
    const almacen = await prisma.almacen.create({ data: { tenantId, nombre: 'Alm test' } });
    const productos = await Promise.all(nombres.map(nombre => prisma.producto.create({
      data: { id: `${tenantId}-${nombre}`, tenantId, nombre, precioCosto: 100, precioVenta: 200, stock: 10,
        categoriaId: categoria.catId, almacenId: almacen.almacenId },
    })));
    return { tenantId, pvId: pv.pvId, productos: productos.map(p => p.id) };
  });
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
function vender(f: Fixture, productos: string[], estado: EstadoVenta = 'ENTREGADA', extras: { createdAt?: Date; costoVentaFecha?: Date; deletedAt?: Date; productoId?: string; clienteId?: string; total?: number } = {}) {
  return withTestTenant(f.tenantId, async () => await prisma.venta.create({
    data: { tenantId: f.tenantId, puntoDeVentaId: f.pvId, cantidad: productos.length || 1, estado, total: 200,
      ...extras, items: { create: productos.map(productoId => ({ productoId, cantidad: 1, precioUnitario: 200, total: 200 })) } },
  }));
}
const ejecutar = (tenantId: string) => withTestTenant(tenantId, () => ejecutarJobAnalyticsNocturno({ tenantId }));
const leer = (tenantId: string) => withTestTenant(tenantId, async () => await prisma.basketAnalysis.findMany({ where: { tenantId }, orderBy: [{ productoA: 'asc' }, { productoB: 'asc' }] }));

describe('basket por empresa en PostgreSQL desechable', () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    verified = true;
    process.env.TENANT_ISOLATION_MODE = 'enforce';
  });

  afterAll(async () => {
    try {
      if (verified) {
        await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${failTrigger}" ON "BasketAnalysis"`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${failTrigger}"()`);
        // Eliminar primero todas las ventas: el fixture incluye una referencia cruzada antigua.
        for (const tenantId of tenantsCreados) await withTestTenant(tenantId, async () => {
          await prisma.basketAnalysis.deleteMany({ where: { tenantId } });
          await prisma.devolucionVenta.deleteMany({ where: { tenantId } });
          if (tenantId === tenants[3]) {
            await prisma.ventaItem.deleteMany({ where: { venta: { tenantId } } });
          }
          await prisma.venta.deleteMany({ where: { tenantId } });
          await prisma.clienteAnalytics.deleteMany({ where: { tenantId } });
          await prisma.cohorteAnalytics.deleteMany({ where: { tenantId } });
          await prisma.cliente.deleteMany({ where: { tenantId } });
          await prisma.auditLog.deleteMany({ where: { entidad: 'CRM_ANALYTICS_MANUAL', entidadId: tenantId } });
        });
        for (const tenantId of tenantsCreados) await withTestTenant(tenantId, async () => {
          await prisma.producto.deleteMany({ where: { tenantId } });
          await prisma.categoria.deleteMany({ where: { tenantId } });
          await prisma.almacen.deleteMany({ where: { tenantId } });
          await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
          await prisma.tenant.delete({ where: { tenantId } });
        });
      }
    } finally {
      if (previousMode === undefined) delete process.env.TENANT_ISOLATION_MODE;
      else process.env.TENANT_ISOLATION_MODE = previousMode;
      await prisma.$disconnect();
    }
  }, cargaExtendida ? 120_000 : 10_000);

  it('filtra ventas, conserva denominadores propios, revierte fallo y retira pares obsoletos', async () => {
    const [a, b] = await Promise.all(tenants.slice(0, 2).map(tenantId => fixture(tenantId)));
    const [ax, ay, az] = a.productos;
    const [bx, by] = b.productos;
    const parA = await vender(a, [ax, ay, bx]); // línea cruzada histórica: nunca se publica
    await vender(a, [], 'FACTURADA', { productoId: ax }); // venta simple histórica
    await vender(a, [], 'ENTREGADA', { productoId: bx }); // referencia directa ajena
    await vender(a, [bx], 'ENTREGADA', { productoId: ax }); // no aplicar fallback a líneas ajenas
    await vender(a, [ax, az], 'PEDIDO');
    await vender(a, [ax, az], 'ANULADA');
    await vender(a, [ax, az], 'ENTREGADA', { deletedAt: new Date() });
    await vender(a, [ax, az], 'FACTURADA', { createdAt: new Date(Date.now() - 100 * 86_400_000) });
    await vender(b, [bx, by], 'FACTURADA');
    await vender(b, [bx, by]);
    await vender(b, [bx]);

    expect(await ejecutar(a.tenantId)).toMatchObject({ basketParesActualizados: 1, errores: [] });
    expect(await ejecutar(b.tenantId)).toMatchObject({ basketParesActualizados: 1, errores: [] });
    expect(await leer(a.tenantId)).toEqual([expect.objectContaining({
      tenantId: a.tenantId, productoA: ax, productoB: ay, coocurrencias: 1, soporte: 0.5, confianza: 1, levantamiento: 1,
    })]);
    expect(await leer(b.tenantId)).toEqual([expect.objectContaining({
      tenantId: b.tenantId, productoA: bx, productoB: by, coocurrencias: 2, soporte: 0.6667, confianza: 1, levantamiento: 1,
    })]);
    const fotoA = await leer(a.tenantId);
    const fotoB = await leer(b.tenantId);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${failTrigger}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${a.tenantId}' THEN RAISE EXCEPTION 'forced basket failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${failTrigger}" BEFORE INSERT ON "BasketAnalysis" FOR EACH ROW EXECUTE FUNCTION "${failTrigger}"()`);
    expect(await ejecutar(a.tenantId)).toMatchObject({ estado: 'parcial', basketParesActualizados: 0,
      etapas: { historial: 'ok', rfm: 'ok', basket: 'error', cohortes: 'ok', churn: 'ok' },
      errores: [expect.stringContaining('forced basket failure')] });
    expect(await leer(a.tenantId)).toEqual(fotoA);
    expect(await leer(b.tenantId)).toEqual(fotoB);
    await prisma.$executeRawUnsafe(`DROP TRIGGER "${failTrigger}" ON "BasketAnalysis"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION "${failTrigger}"()`);
    await withTestTenant(a.tenantId, async () => await prisma.venta.update({
      where: { ventaId: parA.ventaId, tenantId: a.tenantId }, data: { estado: 'ANULADA' },
    }));
    expect(await ejecutar(a.tenantId)).toMatchObject({ basketParesActualizados: 0, errores: [] });
    expect(await leer(a.tenantId)).toEqual([]);
    expect(await leer(b.tenantId)).toEqual(fotoB);
    expect(await ejecutar(b.tenantId)).toMatchObject({ basketParesActualizados: 1, errores: [] });
    expect(await leer(b.tenantId)).toHaveLength(1);
  });

  it('TLA #38: descarta líneas completamente devueltas, conserva SKU remanente y omite anuladas', async () => {
    const f = await fixture(crypto.randomUUID());
    const [a, b] = f.productos;
    const v = await vender(f, [a, b, b], 'ENTREGADA', { total: 600 });
    await withTestTenant(f.tenantId, async () => {
      const lineas = await prisma.ventaItem.findMany({ where: { ventaId: v.ventaId, productoId: b }, orderBy: { id: 'asc' } });
      const devolver = (id: string, estado: 'REGISTRADA' | 'ANULADA') => prisma.devolucionVenta.create({ data: {
        tenantId: f.tenantId, ventaId: v.ventaId, subtotal: 200, descuento: 0, total: 200, estado, createdById: 'qa',
        items: { create: { ventaItemId: id, productoId: b, cantidad: 1, precioUnitario: 200, total: 200,
          costoUnitarioDevolucion: 100, tipoUbicacion: 'punto_venta', ubicacionId: f.pvId } },
      } });
      await devolver(lineas[0].id, 'REGISTRADA');
      const d = await devolver(lineas[1].id, 'ANULADA');
      expect(await ejecutar(f.tenantId)).toMatchObject({ basketParesActualizados: 1, errores: [] });
      expect(await leer(f.tenantId)).toEqual([expect.objectContaining({ productoA: a, productoB: b, coocurrencias: 1 })]);
      await prisma.devolucionVenta.update({ where: { devolucionId: d.devolucionId, tenantId: f.tenantId }, data: { estado: 'REGISTRADA' } });
      expect(await ejecutar(f.tenantId)).toMatchObject({ basketParesActualizados: 0, errores: [] });
      expect(await leer(f.tenantId)).toEqual([]);
      // Repetir el cálculo nunca vuelve a introducir la línea devuelta.
      expect(await ejecutar(f.tenantId)).toMatchObject({ basketParesActualizados: 0, errores: [] });
      const completa = await vender(f, [a, b], 'ENTREGADA', { total: 400 });
      await prisma.devolucionVenta.create({ data: { tenantId: f.tenantId, ventaId: completa.ventaId,
        subtotal: 400, descuento: 0, total: 400, createdById: 'qa' } });
      expect(await ejecutar(f.tenantId)).toMatchObject({ basketParesActualizados: 0, errores: [] });
    });
  });

  it('TLA #39: 90 días por entrega efectiva, fallback histórico y exclusión de pedidos', async () => {
    const f = await fixture(crypto.randomUUID());
    const [a, b, c] = f.productos;
    const ahora = Date.now(), antiguo = new Date(ahora - 100 * 86400000), reciente = new Date(ahora - 86400000);
    await vender(f, [a, b], 'ENTREGADA', { createdAt: antiguo, costoVentaFecha: reciente, total: 400 });
    await vender(f, [a, b], 'FACTURADA', { createdAt: reciente, total: 400 });
    await vender(f, [a, c], 'ENTREGADA', { createdAt: reciente, costoVentaFecha: antiguo, total: 400 });
    await vender(f, [b, c], 'PEDIDO', { createdAt: reciente, total: 400 });
    expect(await ejecutar(f.tenantId)).toMatchObject({ basketParesActualizados: 1, errores: [] });
    expect(await leer(f.tenantId)).toEqual([expect.objectContaining({ productoA: a, productoB: b, coocurrencias: 2, soporte: 1 })]);
  });

  it('recalcula un volumen sintético real dentro del presupuesto de 30 segundos', async () => {
    const tenantId = tenants[2];
    const f = await fixture(tenantId, Array.from({ length: 24 }, (_, i) => `Producto ${i}`));
    const clientes = Array.from({ length: 500 }, (_, i) => ({
      tenantId, clienteId: `${tenantId}-cliente-${i}`, nombre: `Cliente ${i}`,
    }));
    await withTestTenant(tenantId, async () => prisma.cliente.createMany({ data: clientes }));
    for (const grupo of Array.from({ length: 6 }, (_, i) => i)) {
      const productos = f.productos.slice(grupo * 4, grupo * 4 + 4);
      for (let i = 0; i < clientes.length; i += 20) {
        await Promise.all(clientes.slice(i, i + 20).map(({ clienteId }) =>
          vender(f, productos, 'ENTREGADA', { clienteId, total: 800 })));
      }
    }

    const inicio = performance.now();
    const resultado = await withTestTenant(tenantId, () => ejecutarJobAnalyticsManual(tenantId, 'actor-sintetico'));
    const ms = Math.round(performance.now() - inicio);
    expect(resultado).toMatchObject({
      estado: 'exito', clientesActualizados: 500, churnClientesActualizados: 500,
      basketParesActualizados: 36, cohortesActualizadas: 1, errores: [],
    });
    expect(ms).toBeLessThan(30_000);
    expect(await leer(tenantId)).toHaveLength(36);
    console.info(`[crm-analytics-volumen] 500 clientes, 3.000 ventas, 12.000 líneas: ${ms} ms`);
  }, 60_000);

  it.runIf(cargaExtendida)('R10: mide primera ejecución y recálculo de una empresa de alto volumen', async () => {
    const tenantId = tenants[3];
    const numClientes = 5_000, compras = 6, grupos = 16, lineasPorVenta = 4;
    const numVentas = numClientes * compras;
    const f = await fixture(tenantId, Array.from({ length: grupos * lineasPorVenta }, (_, i) => `Producto ${i}`));
    const createdAt = new Date(Date.now() - 86_400_000);
    const clienteId = (i: number) => `${tenantId}-cliente-${i}`;
    await withTestTenant(tenantId, async () => {
      await prisma.cliente.createMany({ data: Array.from({ length: numClientes }, (_, i) => ({
        tenantId, clienteId: clienteId(i), nombre: `Cliente ${i}`,
      })) });
      for (let offset = 0; offset < numVentas; offset += 500) {
        const ventas = Array.from({ length: Math.min(500, numVentas - offset) }, (_, i) => ({
          ventaId: `${tenantId}-venta-${offset + i}`,
          tenantId, clienteId: clienteId(Math.floor((offset + i) / compras)),
          puntoDeVentaId: f.pvId, cantidad: lineasPorVenta, estado: 'ENTREGADA' as const, total: 800, createdAt,
        }));
        expect((await prisma.venta.createMany({ data: ventas })).count).toBe(ventas.length);
        const data = ventas.flatMap(({ ventaId }, i) => {
          const inicio = ((offset + i) % grupos) * lineasPorVenta;
          return f.productos.slice(inicio, inicio + lineasPorVenta).map(productoId =>
            ({ ventaId, productoId, cantidad: 1, precioUnitario: 200, total: 200 }));
        });
        expect((await prisma.ventaItem.createMany({ data })).count).toBe(ventas.length * lineasPorVenta);
      }
    });

    for (const fase of ['inicial', 'recálculo']) {
      const inicio = performance.now();
      const resultado = await ejecutar(tenantId);
      const ms = Math.round(performance.now() - inicio);
      console.info(`[crm-analytics-r10] ${fase}: ${numClientes} clientes, ${numVentas} ventas, ${numVentas * lineasPorVenta} líneas; ${ms} ms; ${resultado.estado}`);
      expect(resultado).toMatchObject({
        estado: 'exito', clientesActualizados: numClientes, churnClientesActualizados: numClientes,
        basketParesActualizados: 96, cohortesActualizadas: 1, errores: [],
        etapas: { historial: 'ok', rfm: 'ok', basket: 'ok', cohortes: 'ok', churn: 'ok' },
      });
      expect(ms).toBeLessThan(30_000);
      const pares = await leer(tenantId);
      expect(pares).toHaveLength(96);
      expect([...new Set(pares.map(par => par.coocurrencias))]).toEqual([numVentas / grupos]);
      const agregados = await withTestTenant(tenantId, async () => await prisma.clienteAnalytics.aggregate({
        where: { tenantId }, _count: { _all: true }, _sum: { totalCompras: true, totalGastado: true },
      }));
      expect(agregados).toMatchObject({
        _count: { _all: numClientes }, _sum: { totalCompras: numVentas, totalGastado: numVentas * 800 },
      });
    }
  }, 180_000);
});
