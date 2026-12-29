/**
 * @description Test de integración real de la valoración de venta CT-1: una
 * venta al contado cuyo costo FIFO tiene una fuente sin tasa publicada vigente
 * debe rechazarse identificando el emisor y el dato faltante (no con un
 * mensaje genérico), sin dejar efectos persistidos y sin inventar tasa ni
 * moneda. La venta con costo valorado continúa generando sus asientos.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import {
  seedPlanContable,
  seedPlantillasGlobales,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import { VentaMutationService } from '@/features/ventas/services/venta-mutation-service';
import { aplicarAjuste, versionStockAjuste } from '@/features/inventario/services/ajuste-inventario';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

const suffix = randomUUID().replaceAll('-', '');
const tenantId = `ct1_venta_val_${suffix}`;
const userId = `ct1_venta_user_${suffix}`;
const bancoId = `ct1_venta_bank_${suffix}`;
const monedaSinTasa = `FX${suffix.slice(0, 6).toUpperCase()}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;

let pvId = '';
let productoSinTasa = '';
let productoValorado = '';
let turnoId = '';

/**
 * @description Construye el actor autenticado de la prueba para el tenant aislado.
 * @param {string} actorId - Identificador del actor.
 * @returns {AuthenticatedUser} Actor con tenant y plan fijo.
 */
function userFor(actorId: string): AuthenticatedUser {
  return {
    userId: actorId,
    name: `Actor ${actorId}`,
    email: `${actorId}@test.local`,
    role: 'admin',
    isActive: true,
    tenantId,
    planFeatures: {
      facturacion: true,
      'ventas-pos': true,
      'ventas-factura': true,
      'cuentas-cobrar': true,
      'turnos-pos': true,
    },
  } as unknown as AuthenticatedUser;
}

/**
 * @description Registra la venta dentro del contexto del tenant.
 * @param {Record<string, unknown>} input - Payload de la venta.
 * @param {string} [idempotencyKey] - Identificador estable de la operación móvil.
 * @returns {Promise<{ ventaId: string }>} Venta creada.
 */
function crearVenta(input: Record<string, unknown>, idempotencyKey?: string) {
  return withTestTenant(tenantId, () =>
    VentaMutationService.create({
      input: input as never,
      idempotencyKey,
      user: userFor(userId),
    }),
  ) as Promise<{ ventaId: string }>;
}

/**
 * @description Siembra un producto con stock y su lote de compra en la moneda dada.
 * @param {string} nombre - Nombre del producto.
 * @param {string} monedaCompra - Moneda de la compra que originó el stock.
 * @returns {Promise<string>} ID del producto creado.
 */
async function seedProductoConLote(nombre: string, monedaCompra: string): Promise<string> {
  const producto = await prisma.producto.create({
    data: {
      nombre,
      precioCosto: 100,
      precioVenta: 15,
      stock: 20,
      tenant: { connect: { tenantId } },
      categoria: { connect: { catId: categoriaId } },
      almacen: { connect: { almacenId: almacenId } },
    },
  });
  const vendor = await prisma.vendor.create({
    data: { nombre: `Prov ${monedaCompra} ${nombre}`, tenantId },
  });
  const compra = await prisma.compraDocumento.create({
    data: { tenantId, proveedorId: vendor.vendorId, formaPago: 'EFECTIVO', estado: 'RECIBIDA', moneda: monedaCompra },
  });
  await prisma.compraDocumentoItem.create({
    data: {
      compraDocumentoId: compra.compraDocumentoId,
      tenantId,
      productoId: producto.id,
      cantidad: 10,
      precioUnitario: 100,
      totalLinea: 1000,
      createdAt: new Date('2026-09-01T00:00:00Z'),
    },
  });
  await prisma.stockUbicacion.create({
    data: { tenantId, productoId: producto.id, tipoUbicacion: 'punto_venta', ubicacionId: pvId, cantidad: 20, cantidadDisponible: 20 },
  });
  return producto.id;
}

let categoriaId = '';
let almacenId = '';

describe('valoración de venta con costo FIFO sin tasa en PostgreSQL aislado', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';

    const identity = await prisma.$queryRaw<Array<{
      databaseName: string;
      roleName: string;
      serverPort: number;
    }>>`
      SELECT current_database() AS "databaseName",
        current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    expect(identity).toHaveLength(1);
    assertDisposableDatabaseIdentity(identity[0], process.env);

    const now = new Date();
    await prisma.tenant.create({ data: { tenantId, nombre: tenantId, slug: tenantId } });
    await prisma.user.create({
      data: { userId, name: `Actor ${userId}`, email: `${userId}@test.local`, password: 'x' },
    });
    await prisma.periodoContable.create({
      data: {
        tenantId,
        tipo: 'MENSUAL',
        estado: 'ABIERTO',
        fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
        fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)),
      },
    });
    await prisma.moneda.upsert({
      where: { codigo: 'CUP' },
      create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP' },
      update: {},
    });
    await prisma.moneda.create({
      data: {
        codigo: monedaSinTasa,
        nombre: `Moneda sin tasa ${suffix}`,
        simbolo: monedaSinTasa,
      },
    });
    await prisma.tenantAccountingPolicy.create({
      data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId },
    });
    await prisma.$transaction((tx) => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({
      data: {
        tenantId,
        activa: true,
        expiracion: new Date(Date.now() + 86_400_000),
        features: { 'contabilidad-formal': true, 'ventas-pos': true, facturacion: true },
      },
    });

    const categoria = await prisma.categoria.create({ data: { nombre: `Cat ${suffix}`, tenantId } });
    categoriaId = categoria.catId;
    const almacen = await prisma.almacen.create({ data: { nombre: `Alm ${suffix}`, tenantId } });
    almacenId = almacen.almacenId;
    const pv = await prisma.puntoDeVenta.create({
      data: { nombre: `PV ${suffix}`, tenantId, tipoCaja: 'SECUNDARIA' },
    });
    pvId = pv.pvId;
    productoSinTasa = await seedProductoConLote(`Prod FX ${suffix}`, monedaSinTasa);
    productoValorado = await seedProductoConLote(`Prod CUP ${suffix}`, 'CUP');
    await prisma.cuentaBancaria.create({
      data: {
        cuentaId: bancoId, tenantId, nombreBanco: `ct1-venta-bank-${suffix}`,
        numeroCuenta: `venta-${suffix}`, tipoCuenta: 'EFECTIVO', moneda: 'CUP', saldo: 0,
      },
    });
    const turno = await prisma.turnoPuntoVenta.create({
      data: { tenantId, puntoDeVentaId: pvId, fondoInicialCup: 0, fondoInicialUsd: 0, estado: 'ABIERTO', tipo: 'NORMAL' },
    });
    turnoId = turno.id;
  });

  it('rechaza la venta identificando emisor y dato, y no deja efectos persistidos', async () => {
    const venta = crearVenta({
      puntoDeVentaId: pvId,
      turnoId,
      metodoPago: 'EFECTIVO',
      montoEfectivo: 15,
      cuentaBancariaId: bancoId,
      items: [{ productoId: productoSinTasa, cantidad: 1, precioUnitario: 15 }],
    });

    // Causa demostrada: la fuente FIFO usa una moneda única sin tasa publicada,
    // así que el costo no tiene monto funcional; el rechazo identifica emisor y dato.
    await expect(venta).rejects.toThrow(/COSTO_VENTA_DEVENGADO/);
    await expect(venta).rejects.toThrow(/monto funcional/);

    const [ventas, stock, asientos] = await Promise.all([
      prisma.venta.count({ where: { tenantId } }),
      prisma.stockUbicacion.findFirstOrThrow({
        where: { tenantId, productoId: productoSinTasa },
        select: { cantidad: true, cantidadDisponible: true },
      }),
      prisma.asiento.count({ where: { tenantId } }),
    ]);
    // Operación rechazada: sin venta, sin movimiento de stock, sin asientos.
    expect(ventas).toBe(0);
    expect(stock.cantidad).toBe(20);
    expect(stock.cantidadDisponible).toBe(20);
    expect(asientos).toBe(0);
  });

  it('contabiliza la venta con costo valorado y su asiento de costo', async () => {
    const venta = await crearVenta({
      puntoDeVentaId: pvId,
      turnoId,
      metodoPago: 'EFECTIVO',
      montoEfectivo: 15,
      cuentaBancariaId: bancoId,
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    });
    expect(venta.ventaId).toBeTruthy();

    const costo = await prisma.asiento.findUniqueOrThrow({
      where: {
        tenantId_origenTipo_origenId: {
          tenantId,
          origenTipo: 'venta_costo',
          origenId: venta.ventaId,
        },
      },
      include: { lineas: true },
    });
    expect(costo.estado).toBe('CONTABILIZADO');
    const totalCosto = costo.lineas.reduce((sum, linea) => sum.add(linea.debe), costo.lineas[0].debe.mul(0));
    // Costo FIFO real de la fuente CUP: 1 unidad × 100.
    expect(totalCosto.toString()).toBe('100');
  });

  it('dos ventas móviles distintas compiten por la última unidad sin duplicar cobros ni kardex', async () => {
    const productoId = await seedProductoConLote(`Última unidad ${randomUUID()}`, 'CUP');
    const stock = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } });
    await prisma.stockUbicacion.update({ where: { id: stock.id }, data: { cantidad: 1, cantidadDisponible: 1 } });
    const input = {
      puntoDeVentaId: pvId, turnoId, metodoPago: 'EFECTIVO', montoEfectivo: 15,
      montoRecibidoEfectivo: 15, tipoVencimiento: 'contra_pago',
      items: [{ productoId, cantidad: 1, precioUnitario: 15 }],
    };
    const where = { tenantId, turnoId };
    const cashBefore = await prisma.venta.aggregate({ where, _sum: { montoEfectivo: true } });
    const keys = [randomUUID(), randomUUID()];
    const { attempts } = await prisma.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT id FROM "StockUbicacion" WHERE id = ${stock.id} FOR UPDATE`;
      const attempts = Promise.allSettled(keys.map(key => crearVenta(input, key)));
      for (let retry = 0; retry < 100; retry++) {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
        const [{ blocked }] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
          WITH RECURSIVE waiting(pid) AS (
            SELECT ${pid}::int
            UNION
            SELECT a.pid FROM pg_stat_activity a JOIN waiting w
              ON w.pid = ANY(pg_blocking_pids(a.pid))
            WHERE a.wait_event_type = 'Lock'
          )
          SELECT count(*) >= 3 AS blocked FROM waiting`;
        if (blocked) return { attempts };
        await wait(20);
      }
      throw new Error('Ambas ventas debían quedar bloqueadas antes de liberar la unidad.');
    }, { timeout: 10_000 });
    const outcomes = await attempts;
    const winners = outcomes.filter(result => result.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    const receipt = await prisma.ventaMovilRecibo.findMany({ where: { tenantId, clave: { in: keys } } });
    expect(receipt).toHaveLength(1);
    const replay = await crearVenta(input, receipt[0].clave);
    expect(replay.ventaId).toBe(receipt[0].ventaId);
    const [balance, movements, sale] = await Promise.all([
      prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } }),
      prisma.stockMoveLine.findMany({ where: { tenantId, productoId } }),
      prisma.venta.findUniqueOrThrow({ where: { ventaId: receipt[0].ventaId } }),
    ]);
    expect(balance.cantidadDisponible).toBe(0);
    expect(movements.map(m => m.cantidad)).toEqual([-1]);
    expect(sale.montoEfectivo).toBe(15);
    const cashAfter = await prisma.venta.aggregate({ where, _sum: { montoEfectivo: true } });
    expect((cashAfter._sum.montoEfectivo ?? 0) - (cashBefore._sum.montoEfectivo ?? 0)).toBe(15);
  });

  it('venta web frente a ajuste móvil no conserva un ajuste basado en stock obsoleto', async () => {
    const productoId = await seedProductoConLote(`Carrera ${randomUUID()}`, 'CUP');
    const stock = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } });
    const versionStock = versionStockAjuste(stock);
    const sale = () => crearVenta({
      puntoDeVentaId: pvId, turnoId, metodoPago: 'EFECTIVO', montoEfectivo: 15,
      montoRecibidoEfectivo: 15, tipoVencimiento: 'contra_pago',
      items: [{ productoId, cantidad: 1, precioUnitario: 15 }],
    });
    const adjust = () => withTestTenant(tenantId, () => aplicarAjuste({
      productoId, ubicacionId: pvId, tipoUbicacion: 'punto_venta', motivo: 'PERDIDA',
      cantidadContada: 18,
    }, userFor(userId), { id: randomUUID(), versionStock }));
    const outcomes = await Promise.allSettled([sale(), adjust()]);
    const balance = await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } });
    const movements = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId } });
    expect(outcomes.some(result => result.status === 'fulfilled')).toBe(true);
    expect(balance.cantidad).toBe(20 + movements.reduce((sum, item) => sum + item.cantidad, 0));
    expect(balance.cantidadDisponible).toBeGreaterThanOrEqual(0);
    if (outcomes[0].status === 'fulfilled' && outcomes[1].status === 'rejected') {
      expect(balance.cantidad).toBe(19);
      expect(movements.map(m => m.cantidad)).toEqual([-1]);
    }
  });

  it.each(['venta', 'ajuste'] as const)('verifica el orden %s primero entre venta web y ajuste móvil', async first => {
    const productoId = await seedProductoConLote(`Orden ${randomUUID()}`, 'CUP');
    const stock = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } });
    const versionStock = versionStockAjuste(stock);
    const operation = { id: randomUUID(), versionStock };
    const adjust = () => withTestTenant(tenantId, () => aplicarAjuste({
      productoId, ubicacionId: pvId, tipoUbicacion: 'punto_venta', motivo: 'PERDIDA', cantidadContada: 18,
    }, userFor(userId), operation));
    const sale = () => crearVenta({
      puntoDeVentaId: pvId, turnoId, metodoPago: 'EFECTIVO', montoEfectivo: 15,
      montoRecibidoEfectivo: 15, tipoVencimiento: 'contra_pago',
      items: [{ productoId, cantidad: 1, precioUnitario: 15 }],
    });
    const ordered = first === 'venta' ? [sale, adjust] : [adjust, sale];
    const { outcomes } = await prisma.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT id FROM "StockUbicacion" WHERE id = ${stock.id} FOR UPDATE`;
      const pending = [];
      for (const run of ordered) {
        pending.push(Promise.allSettled([run()]));
        let blocked = false;
        for (let retry = 0; retry < 100 && !blocked; retry++) {
          const [row] = await prisma.$queryRaw<Array<{ count: number }>>`
            WITH RECURSIVE waiting(pid) AS (
              SELECT ${pid}::int
              UNION
              SELECT a.pid FROM pg_stat_activity a JOIN waiting w
                ON w.pid = ANY(pg_blocking_pids(a.pid))
              WHERE a.wait_event_type = 'Lock'
            )
            SELECT count(*)::int AS count FROM waiting`;
          blocked = row.count > pending.length;
          if (!blocked) await wait(20);
        }
        expect(blocked).toBe(true);
      }
      return { outcomes: Promise.all(pending) };
    }, { timeout: 10_000 });
    const [[winner], [follower]] = await outcomes;
    expect(winner.status).toBe('fulfilled');
    if (first === 'venta') {
      expect(follower).toMatchObject({
        status: 'rejected', reason: { code: expect.stringMatching(/^(CONFLICT|STOCK_CAMBIO)$/) },
      });
    } else {
      expect(follower.status).toBe('fulfilled');
      const receipt = await adjust();
      expect((await adjust()).id).toBe(receipt.id);
    }
    const final = await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } });
    const movements = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId } });
    expect(final.cantidad).toBe(first === 'venta' ? 19 : 17);
    expect(movements.map(m => m.cantidad).sort((a, b) => a - b))
      .toEqual(first === 'venta' ? [-1] : [-2, -1]);
  });

  it('no acepta un precio desactualizado del móvil aunque el operador sea administrador', async () => {
    await expect(crearVenta({
      puntoDeVentaId: pvId,
      turnoId,
      metodoPago: 'EFECTIVO',
      montoEfectivo: 14,
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 14 }],
    }, randomUUID())).rejects.toMatchObject({ code: 'PRICE_MISMATCH' });
  });

  it('reconcilia dos envíos simultáneos y una respuesta perdida sin duplicar stock', async () => {
    const key = randomUUID();
    const input = {
      puntoDeVentaId: pvId,
      turnoId,
      metodoPago: 'EFECTIVO',
      montoEfectivo: 15,
      tipoVencimiento: 'contra_pago',
      montoRecibidoEfectivo: 20,
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    };
    const where = { tenantId, productoId: productoValorado, ubicacionId: pvId };
    const before = await prisma.stockUbicacion.findFirstOrThrow({ where });
    const count = await prisma.venta.count({ where: { tenantId } });
    const [first, second] = await Promise.all([crearVenta(input, key), crearVenta(input, key)]);
    expect(second.ventaId).toBe(first.ventaId);
    expect(first).toMatchObject({
      turnoId, montoEfectivo: 15, montoRecibidoEfectivo: 20, cambioDevuelto: 5,
    });
    const retry = await crearVenta(Object.fromEntries(Object.entries(input).reverse()), key);
    expect(retry.ventaId).toBe(first.ventaId);
    await expect(crearVenta({ ...input, montoEfectivo: 30 }, key))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await prisma.venta.count({ where: { tenantId } })).toBe(count + 1);
    const after = await prisma.stockUbicacion.findFirstOrThrow({ where });
    expect(after.cantidad).toBe(before.cantidad - 1);
    expect(after.cantidadDisponible).toBe(before.cantidadDisponible - 1);
  });

  it('con cliente registra una sola factura pagada en efectivo sin saldo pendiente', async () => {
    await prisma.tipoPago.create({
      data: { tenantId, nombre: 'Efectivo', cuentaDefecto: bancoId },
    });
    const { clienteId } = await prisma.cliente.create({ data: { tenantId, nombre: randomUUID() } });
    const key = randomUUID();
    const input = {
      puntoDeVentaId: pvId, turnoId, clienteId, metodoPago: 'EFECTIVO',
      montoEfectivo: 15, montoRecibidoEfectivo: 20, tipoVencimiento: 'contra_pago',
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    };
    const first = await crearVenta(input, key);
    expect((await crearVenta(input, key)).ventaId).toBe(first.ventaId);
    const invoices = await prisma.factura.findMany({ where: { tenantId, clienteId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0].estado).toBe('PAGADA');
    const payments = await prisma.reconciliacionVenta.findMany({
      where: { tenantId, ventaId: first.ventaId, cuentaId: bancoId },
    });
    expect(payments).toHaveLength(1);
    expect(Number(payments[0].monto)).toBe(15);
    const debts = await prisma.cuentaPorCobrar.findMany({ where: { tenantId, clienteId } });
    expect(debts.every((row) => Number(row.montoDeuda) === Number(row.montoPagado))).toBe(true);
  });

  it('registra el contrato móvil de crédito una vez y conserva una sola deuda', async () => {
    const { clienteId } = await prisma.cliente.create({ data: { tenantId, nombre: suffix } });
    const key = randomUUID();
    const input = {
      puntoDeVentaId: pvId,
      clienteId,
      metodoPago: 'CREDITO',
      tipoVencimiento: 'fecha',
      fechaVencimiento: '2035-12-31',
      descuento: 0,
      observaciones: '',
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    };
    const first = await crearVenta(input, key);
    const retry = await crearVenta(input, key);
    expect(retry.ventaId).toBe(first.ventaId);
    const debts = await prisma.cuentaPorCobrar.findMany({ where: { tenantId, clienteId } });
    expect(debts).toHaveLength(1);
    expect(Number(debts[0].montoDeuda)).toBe(15);
  });

  it('confirma ambos cobros mixtos una vez y revierte todo sin cuenta bancaria', async () => {
    const { clienteId } = await prisma.cliente.create({ data: { tenantId, nombre: randomUUID() } });
    const stock = { tenantId, productoId: productoValorado, ubicacionId: pvId };
    const before = await prisma.stockUbicacion.findFirstOrThrow({ where: stock });
    const key = randomUUID();
    const input = {
      puntoDeVentaId: pvId, turnoId, clienteId, metodoPago: 'MIXTO',
      montoEfectivo: 5, montoRecibidoEfectivo: 8, montoTransferencia: 10,
      tipoVencimiento: 'contra_pago',
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    };
    await expect(crearVenta(input, key)).rejects.toMatchObject({
      code: 'CONFIGURACION_COBRO_INVALIDA',
    });
    expect(await prisma.factura.count({ where: { tenantId, clienteId } })).toBe(0);
    expect(await prisma.venta.count({ where: { tenantId, clienteId } })).toBe(0);
    expect((await prisma.stockUbicacion.findFirstOrThrow({ where: stock })).cantidadDisponible)
      .toBe(before.cantidadDisponible);
    const bank = await prisma.cuentaBancaria.create({ data: {
      cuentaId: randomUUID(), tenantId, nombreBanco: 'Banco de prueba',
      numeroCuenta: randomUUID(), tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 0,
    } });
    await prisma.tipoPago.create({ data: {
      tenantId, nombre: 'Transferencia', cuentaDefecto: bank.cuentaId,
    } });
    const cajaBefore = await prisma.cuentaBancaria.findUniqueOrThrow({
      where: { cuentaId: bancoId },
    });
    const [first, retry] = await Promise.all([crearVenta(input, key), crearVenta(input, key)]);
    expect(retry.ventaId).toBe(first.ventaId);
    expect(first).toMatchObject({ cambioDevuelto: 3, turnoId });
    const payments = await prisma.reconciliacionVenta.findMany({
      where: { tenantId, ventaId: first.ventaId },
    });
    expect(payments).toHaveLength(2);
    expect(new Map(payments.map(payment => [payment.cuentaId, Number(payment.monto)])))
      .toEqual(new Map([[bancoId, 5], [bank.cuentaId, 10]]));
    expect(await prisma.ventaMovilRecibo.count({ where: { tenantId, ventaId: first.ventaId } }))
      .toBe(1);
    expect(await prisma.factura.findUnique({ where: { ventaId: first.ventaId } }))
      .toMatchObject({ estado: 'PAGADA', cuentaBancariaId: null });
    expect((await prisma.stockUbicacion.findFirstOrThrow({ where: stock })).cantidadDisponible)
      .toBe(before.cantidadDisponible - 1);
    const [cajaAfter, bankAfter] = await Promise.all(
      [bancoId, bank.cuentaId].map(cuentaId =>
        prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })),
    );
    expect(Number(cajaAfter.saldo) - Number(cajaBefore.saldo)).toBe(5);
    expect(Number(bankAfter.saldo)).toBe(10);

    const remaining = await prisma.stockUbicacion.findFirstOrThrow({ where: stock });
    await prisma.stockUbicacion.update({
      where: { id: remaining.id }, data: { cantidad: 1, cantidadDisponible: 1 },
    });
    const keys = [randomUUID(), randomUUID()];
    const outcomes = await Promise.allSettled(keys.map(clave => crearVenta(input, clave)));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const receipts = await prisma.ventaMovilRecibo.findMany({
      where: { tenantId, clave: { in: keys } },
    });
    expect(receipts).toHaveLength(1);
    expect(await prisma.venta.count({ where: { tenantId, clienteId } })).toBe(2);
    expect(await prisma.reconciliacionVenta.count({
      where: { tenantId, ventaId: receipts[0].ventaId },
    })).toBe(2);
    const [finalCash, finalBank] = await Promise.all(
      [bancoId, bank.cuentaId].map(cuentaId =>
        prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })),
    );
    expect(Number(finalCash.saldo) - Number(cajaAfter.saldo)).toBe(5);
    expect(Number(finalBank.saldo) - Number(bankAfter.saldo)).toBe(10);
    expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: remaining.id } }))
      .cantidadDisponible).toBe(0);
  });

  it('no traslada el efectivo a otro turno ni crea una venta sin turno explícito', async () => {
    const closed = await prisma.turnoPuntoVenta.create({
      data: { tenantId, puntoDeVentaId: pvId, estado: 'CERRADO', fechaCierre: new Date() },
    });
    const input = {
      puntoDeVentaId: pvId, metodoPago: 'EFECTIVO', montoEfectivo: 15,
      montoRecibidoEfectivo: 20, tipoVencimiento: 'contra_pago',
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    };
    const before = await prisma.venta.count({ where: { tenantId } });
    await expect(crearVenta({ ...input, turnoId: closed.id }, randomUUID()))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(crearVenta(input, randomUUID())).rejects.toMatchObject({ code: 'NO_TURNO_ACTIVO' });
    expect(await prisma.venta.count({ where: { tenantId } })).toBe(before);
  });

  it('no abre un turno al recibir una venta móvil sin caja abierta', async () => {
    const pv = await prisma.puntoDeVenta.create({
      data: { tenantId, nombre: `Cerrado ${suffix}`, tipoCaja: 'SECUNDARIA' },
    });
    await expect(crearVenta({
      puntoDeVentaId: pv.pvId,
      metodoPago: 'EFECTIVO',
      montoEfectivo: 15,
      items: [{ productoId: productoValorado, cantidad: 1, precioUnitario: 15 }],
    }, randomUUID())).rejects.toMatchObject({ code: 'NO_TURNO_ACTIVO' });
    expect(await prisma.turnoPuntoVenta.count({
      where: { tenantId, puntoDeVentaId: pv.pvId },
    })).toBe(0);
  });

  if (process.env.FMD_IOS_E2E === '1') {
    it('recupera desde dos procesos iOS una venta confirmada sin respuesta', async () => {
      const { runSaleBridge } = await import('./sale-sync-bridge');
      const { hash } = await import('bcryptjs');
      const testPassword = randomUUID();
      await prisma.user.update({
        where: { userId },
        data: {
          password: await hash(testPassword, 4),
          isActive: true, emailVerified: true, emailVerifiedAt: new Date(), onboardingStatus: null,
        },
      });
      await prisma.tenantMembership.create({
        data: { tenantId, userId, tenantRole: 'manager', isActive: true },
      });
      await prisma.tenantLicense.updateMany({
        where: { tenantId },
        data: { features: { ...userFor(userId).planFeatures, 'contabilidad-formal': true } },
      });
      const { clienteId } = await prisma.cliente.create({ data: { tenantId, nombre: randomUUID() } });
      const where = { tenantId, productoId: productoValorado, ubicacionId: pvId };
      const before = await prisma.stockUbicacion.findFirstOrThrow({ where });
      const saleID = await runSaleBridge(
        userFor(userId), pvId, productoValorado, clienteId, testPassword,
      );
      const sales = await prisma.venta.findMany({ where: { tenantId, clienteId } });
      expect(sales.map((sale) => sale.ventaId)).toEqual([saleID]);
      const debts = await prisma.cuentaPorCobrar.findMany({ where: { tenantId, clienteId } });
      expect(debts.map((debt) => Number(debt.montoDeuda))).toEqual([15]);
      const after = await prisma.stockUbicacion.findFirstOrThrow({ where });
      expect(after.cantidad).toBe(before.cantidad - 1);
      expect(after.cantidadDisponible).toBe(before.cantidadDisponible - 1);
    }, 600_000);
  }

  afterAll(async () => {
    if (previousFormalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
    else process.env.CONTABILIDAD_FORMAL_MODE = previousFormalMode;
  });
});
