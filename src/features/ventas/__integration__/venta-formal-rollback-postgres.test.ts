/**
 * @description Test de integración real del rollback físico formal de la venta
 * de productos (R6.1, familia comercial).
 *
 * La venta es la operación que más escrituras operativas abre a la vez: la
 * venta y sus líneas, el descuento de stock, el kardex, la factura, la cuenta
 * por cobrar (o la reconciliación y el cobro en efectivo) y el asiento formal.
 * El test comprueba, en modo `enforce`, que el fallo del insert del asiento
 * revierte **todas** esas escrituras juntas: no queda venta, ni factura, ni
 * cuenta por cobrar, ni saldo bancario, ni kardex, ni el asiento.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import {
  seedPlanContable,
  seedPlantillasGlobales,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import { VentaLifecycleService } from '@/features/ventas/services/venta-lifecycle-service';
import { AccountingReconciliationService } from '@/features/contabilidad/services/accounting-reconciliation-service';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { VentaMutationService } from '@/features/ventas/services/venta-mutation-service';
import { DevolucionVentaService } from '@/features/ventas/services/devolucion-venta-service';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

const suffix = randomUUID().replaceAll('-', '');
const tenantId = `formal_venta_${suffix}`;
const userId = `formal_user_${suffix}`;
const ledgerFailUserId = `formal_ledger_fail_${suffix}`;
const bancoId = `formal_venta_bank_${suffix}`;
const tarjetaId = `formal_venta_card_${suffix}`;
const ledgerFailureFunction = `formal_venta_ledger_failure_${suffix}`;
const ledgerFailureTrigger = `formal_venta_ledger_trigger_${suffix}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;
const previousOutboxFlag = process.env.CRM_LOYALTY_OUTBOX_ENABLED;

let pvId = '';
let productoId = '';
let clienteId = '';
let turnoId = '';

/**
 * @description Construye el actor autenticado de la prueba para el tenant aislado.
 * @param {string} actorId - Identificador del actor (marca el failpoint cuando hace falta).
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
 * @param {string} actorId - Actor que ejecuta la operación.
 * @returns {Promise<{ ventaId: string }>} Venta creada.
 */
function crearVenta(input: Record<string, unknown>, actorId = userId) {
  return withTestTenant(tenantId, () =>
    VentaMutationService.create({
      input: input as never,
      user: userFor(actorId),
    }),
  ) as Promise<{ ventaId: string }>;
}

/**
 * @description Captura el estado operativo y el libro mayor para comparar
 * antes/después del failpoint.
 * @returns {Promise<object>} Fotografía del estado persistido del tenant.
 */
async function readSnapshot() {
  const [
    ventas,
    items,
    facturas,
    cxcs,
    reconciliaciones,
    kardex,
    stock,
    banco,
    serie,
    asientos,
    lineas,
    allocations,
  ] = await Promise.all([
    prisma.venta.count({ where: { tenantId } }),
    prisma.ventaItem.count({ where: { venta: { tenantId } } }),
    prisma.factura.count({ where: { tenantId } }),
    prisma.cuentaPorCobrar.findMany({
      where: { tenantId },
      select: { id: true, montoDeuda: true, montoPagado: true, estado: true },
      orderBy: { id: 'asc' },
    }),
    prisma.reconciliacionVenta.count({ where: { tenantId } }),
    prisma.stockMoveLine.count({ where: { tenantId } }),
    prisma.stockUbicacion.findMany({
      where: { tenantId },
      select: { productoId: true, cantidad: true, cantidadDisponible: true },
      orderBy: { productoId: 'asc' },
    }),
    prisma.cuentaBancaria.findUniqueOrThrow({
      where: { cuentaId: bancoId },
      select: { saldo: true },
    }),
    prisma.serieFacturacion.findMany({
      where: { tenantId },
      select: { serieId: true, consecutivo: true },
      orderBy: { serieId: 'asc' },
    }),
    prisma.asiento.findMany({
      where: { tenantId },
      orderBy: { tenantSequence: 'asc' },
      select: {
        asientoId: true,
        origenTipo: true,
        origenId: true,
        estado: true,
        hash: true,
        hashAnterior: true,
      },
    }),
    prisma.asientoLinea.count({ where: { tenantId } }),
    prisma.purchaseAllocation.findMany({
      where: { tenantId },
      select: { id: true, cantidad: true, ventaItemId: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  const monetarySnapshots = await prisma.temporalDocumentMoneySnapshot.count({ where: { tenantId } });
  return {
    monetarySnapshots,
    ventas,
    items,
    facturas,
    reconciliaciones,
    kardex,
    lineas,
    cxcs: cxcs.map((cxc) => ({
      id: cxc.id,
      montoDeuda: cxc.montoDeuda.toString(),
      montoPagado: cxc.montoPagado.toString(),
      estado: cxc.estado,
    })),
    stock: stock.map((row) => ({
      productoId: row.productoId,
      cantidad: row.cantidad,
      disponible: row.cantidadDisponible,
    })),
    banco: banco.saldo.toString(),
    serie: serie.map((row) => ({ serieId: row.serieId, consecutivo: row.consecutivo })),
    allocations: allocations.map((row) => ({
      id: row.id,
      cantidad: row.cantidad,
      ventaItemId: row.ventaItemId,
    })),
    ledger: asientos.map((row) => ({
      id: row.asientoId,
      origenTipo: row.origenTipo,
      origenId: row.origenId,
      estado: row.estado,
      hash: row.hash,
      hashAnterior: row.hashAnterior,
    })),
  };
}

describe(
  'rollback fisico formal de la venta de productos en PostgreSQL aislado',
  { timeout: 120_000 },
  () => {
    beforeAll(async () => {
      process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
      process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'false';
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

      await prisma.tenant.create({
        data: {
          tenantId,
          nombre: `formal-venta-${suffix}`,
          slug: `formal-venta-${suffix}`,
        },
      });
      // Los actores existen como usuarios reales: el kardex los referencia por
      // clave foranea y el trigger los distingue por su identificador.
      for (const actorId of [userId, ledgerFailUserId]) {
        await prisma.user.create({
          data: {
            userId: actorId,
            name: `Actor ${actorId}`,
            email: `${actorId}@test.local`,
            password: 'x',
          },
        });
      }
      const now = new Date();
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

      const categoria = await prisma.categoria.create({
        data: { nombre: `Cat ${suffix}`, tenantId },
      });
      const almacen = await prisma.almacen.create({
        data: { nombre: `Alm ${suffix}`, tenantId },
      });
      const pv = await prisma.puntoDeVenta.create({
        data: { nombre: `PV ${suffix}`, tenantId, tipoCaja: 'SECUNDARIA' },
      });
      pvId = pv.pvId;
      const producto = await prisma.producto.create({
        data: {
          nombre: `Prod ${suffix}`,
          precioCosto: 100,
          precioVenta: 500,
          stock: 20,
          tenant: { connect: { tenantId } },
          categoria: { connect: { catId: categoria.catId } },
          almacen: { connect: { almacenId: almacen.almacenId } },
        },
      });
      productoId = producto.id;
      const cliente = await prisma.cliente.create({
        data: { nombre: `Cliente ${suffix}`, tenantId },
      });
      clienteId = cliente.clienteId;
      // Lote de compra: da origen al costo FIFO que la venta devenga.
      const vendor = await prisma.vendor.create({
        data: { nombre: `Proveedor ${suffix}`, tenantId },
      });
      const compra = await prisma.compraDocumento.create({
        data: {
          tenantId,
          proveedorId: vendor.vendorId,
          formaPago: 'EFECTIVO',
          estado: 'RECIBIDA',
        },
      });
      await prisma.compraDocumentoItem.create({
        data: {
          compraDocumentoId: compra.compraDocumentoId,
          tenantId,
          productoId,
          // Toda la existencia sintética (20 unidades) tiene origen FIFO verificable.
          // La suite combinada consume más de diez; no permitir stock sin procedencia.
          cantidad: 20,
          precioUnitario: 100,
          totalLinea: 2000,
          createdAt: new Date('2026-09-01T00:00:00Z'),
        },
      });
      await prisma.stockUbicacion.create({
        data: {
          tenantId,
          productoId,
          tipoUbicacion: 'punto_venta',
          ubicacionId: pvId,
          cantidad: 20,
          cantidadDisponible: 20,
        },
      });

      const banco = await prisma.cuentaBancaria.create({
        data: {
          cuentaId: bancoId,
          tenantId,
          nombreBanco: `formal-venta-bank-${suffix}`,
          numeroCuenta: `venta-${suffix}`,
          tipoCuenta: 'EFECTIVO',
          moneda: 'CUP',
          saldo: 0,
        },
      });
      expect(banco.cuentaId).toBe(bancoId);
      await prisma.tipoPago.create({
        data: {
          tenantId,
          nombre: `Efectivo ${suffix}`,
          requiereCuenta: true,
          cuentaDefecto: bancoId,
        },
      });
      await prisma.cuentaBancaria.create({ data: {
        cuentaId: tarjetaId, tenantId, nombreBanco: 'Banco tarjeta', numeroCuenta: `card-${suffix}`,
        tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 0,
      } });
      await prisma.tipoPago.create({ data: { tenantId, nombre: 'Tarjeta', cuentaDefecto: tarjetaId } });
      const turno = await prisma.turnoPuntoVenta.create({
        data: {
          tenantId,
          puntoDeVentaId: pvId,
          fondoInicialCup: 0,
          fondoInicialUsd: 0,
          estado: 'ABIERTO',
          tipo: 'NORMAL',
        },
      });
      turnoId = turno.id;

      await prisma.$executeRawUnsafe(
        `CREATE FUNCTION public."${ledgerFailureFunction}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${tenantId}' AND NEW."createdBy" LIKE 'formal_ledger_fail_%' THEN RAISE EXCEPTION 'forced asiento failure' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER "${ledgerFailureTrigger}" BEFORE INSERT ON public."asientos" FOR EACH ROW EXECUTE FUNCTION public."${ledgerFailureFunction}"()`,
      );
    });

    afterAll(async () => {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${ledgerFailureTrigger}" ON public."asientos"`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public."${ledgerFailureFunction}"()`);
      if (previousFormalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
      else process.env.CONTABILIDAD_FORMAL_MODE = previousFormalMode;
      if (previousOutboxFlag === undefined) delete process.env.CRM_LOYALTY_OUTBOX_ENABLED;
      else process.env.CRM_LOYALTY_OUTBOX_ENABLED = previousOutboxFlag;
    });

    it('lee el turno activo con arqueos después de aplicar todas las migraciones', async () => {
      const turno = await prisma.turnoPuntoVenta.findFirstOrThrow({
        where: { tenantId, id: turnoId, estado: 'ABIERTO' }, include: { arqueos: true },
      });
      expect(turno).toMatchObject({ id: turnoId, arqueos: [] });
      const arqueo = await prisma.arqueoCaja.create({ data: { tenantId, turnoId, puntoDeVentaId: pvId } });
      try {
        expect(arqueo).toMatchObject({ billetes10Cup: 0, billetes5Cup: 0, billetes1Cup: 0 });
      } finally { await prisma.arqueoCaja.delete({ where: { id: arqueo.id } }); }
    });

    it('R18 #71 anulación respeta el orden contabilidad antes de venta de la conciliación', async () => {
      const venta = await crearVenta({
        puntoDeVentaId: pvId, clienteId, turnoId, metodoPago: 'CREDITO', montoCredito: 500,
        tipoVencimiento: 'plazo', items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
      });
      let cancellation!: Promise<PromiseSettledResult<unknown>>;
      const accounting = prisma.$transaction(async tx => {
        await acquireAccountingTenantLock(tx, tenantId);
        const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        cancellation = Promise.allSettled([withTestTenant(tenantId, () =>
          VentaLifecycleService.anularVentaPorEstado({ ventaId: venta.ventaId, user: userFor(userId) })
        )]).then(results => results[0]);
        // Wait for the actual cancellation to request the very lock held by accounting.
        let reached = false;
        for (let i = 0; i < 150; i++) {
          const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
              AND ${holder.pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%pg_advisory_xact_lock%'
          `;
          if (Number(row.n) === 1) { reached = true; break; }
          await new Promise(r => setTimeout(r, 20));
        }
        expect(reached, 'anulación llegó al lock contable real').toBe(true);
        // Same sequence as reconcileSale: accounting lock, then sale row.
        // With the old order, PostgreSQL detects the real cycle and aborts one transaction.
        await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "tenantId" = ${tenantId}
          AND "ventaId" = ${venta.ventaId} FOR UPDATE`;
      }, { timeout: 15000 });
      const [accountingResult] = await Promise.allSettled([accounting]);
      expect(cancellation).toBeDefined();
      const cancellationResult = await cancellation;
      expect([accountingResult.status, cancellationResult.status]).toEqual(['fulfilled', 'fulfilled']);
      expect((await prisma.venta.findUniqueOrThrow({ where: { ventaId: venta.ventaId } })).estado).toBe('ANULADA');
    }, 20000);

    it('R19 #77 devolución y conciliación adquieren el bloqueo de la misma venta sin interbloqueo', async () => {
      const { ventaId } = await crearVenta({
        puntoDeVentaId: pvId, clienteId, turnoId, metodoPago: 'CREDITO', montoCredito: 500,
        tipoVencimiento: 'plazo', items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
      });
      const item = await prisma.ventaItem.findFirstOrThrow({ where: { ventaId } });
      const input = { ventaId, items: [{ ventaItemId: item.id, cantidad: 1 }],
        motivo: 'R19 concurrencia', preferenciaFinanciera: 'SALDO_FAVOR' as const, idempotencyKey: randomUUID() };
      let refund!: Promise<PromiseSettledResult<unknown>>;
      const accounting = prisma.$transaction(async tx => {
        // Emula el orden de la conciliación con el nuevo gate por venta.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['venta-mutation', tenantId, ventaId])}, 0))`;
        await acquireAccountingTenantLock(tx, tenantId);
        const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        refund = Promise.allSettled([withTestTenant(tenantId, () =>
          DevolucionVentaService.registrar({ input, user: userFor(userId) })
        )]).then(results => results[0]);
        let reached = false;
        for (let i = 0; i < 150; i++) {
          const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
              AND ${holder.pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%pg_advisory_xact_lock%'
          `;
          if (Number(row.n) === 1) { reached = true; break; }
          await new Promise(r => setTimeout(r, 20));
        }
        expect(reached, 'devolución alcanzó el advisory lock del reconciliador').toBe(true);
        await tx.$queryRaw`SELECT "ventaId" FROM "Venta" WHERE "tenantId" = ${tenantId}
          AND "ventaId" = ${ventaId} FOR UPDATE`;
      }, { timeout: 15000 });
      const [accountingResult] = await Promise.allSettled([accounting]);
      expect(refund).toBeDefined();
      const refundResult = await refund;
      expect([accountingResult.status, refundResult.status]).toEqual(['fulfilled', 'fulfilled']);
      const refunds = await prisma.devolucionVenta.findMany({ where: { tenantId, ventaId } });
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ total: 500, montoAplicadoCxc: 500 });
    }, 20000);

    it('R19 #77 conciliación real primero y devolución concurrente conservan los importes', async () => {
      const { ventaId } = await crearVenta({
        puntoDeVentaId: pvId, clienteId, turnoId, metodoPago: 'CREDITO', montoCredito: 500,
        tipoVencimiento: 'plazo', items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
      });
      const item = await prisma.ventaItem.findFirstOrThrow({ where: { ventaId } });
      const tipo = await prisma.tipoPago.findFirstOrThrow({ where: { tenantId, cuentaDefecto: bancoId } });
      const actor = userFor(userId);
      actor.planFeatures = { ...actor.planFeatures, contabilidad: true };
      const bankBefore = await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: bancoId } });
      let payment!: Promise<PromiseSettledResult<unknown>>;
      let refund!: Promise<PromiseSettledResult<unknown>>;
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "cuentaId" FROM "CuentaBancaria" WHERE "tenantId" = ${tenantId} AND "cuentaId" = ${bancoId} FOR UPDATE`;
        const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        payment = Promise.allSettled([withTestTenant(tenantId, () => AccountingReconciliationService.reconcileSale({
          input: { ventaId, monto: 200, cuentaId: bancoId, tipoPagoId: tipo.tipoId,
            moneda: 'CUP', idempotencyKey: randomUUID() }, user: actor,
        }))]).then(results => results[0]);
        let paymentPid: number | undefined;
        for (let i = 0; i < 150; i++) {
          const [row] = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid FROM pg_stat_activity WHERE datname = current_database()
              AND ${holder.pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%CuentaBancaria%'
          `;
          if (row) { paymentPid = row.pid; break; }
          await new Promise(r => setTimeout(r, 20));
        }
        expect(paymentPid, 'el cobro real obtuvo gate y espera el banco').toBeDefined();
        refund = Promise.allSettled([withTestTenant(tenantId, () => DevolucionVentaService.registrar({
          input: { ventaId, items: [{ ventaItemId: item.id, cantidad: 1 }],
            motivo: 'R19 cobro y devolución', preferenciaFinanciera: 'SALDO_FAVOR', idempotencyKey: randomUUID() },
          user: actor,
        }))]).then(results => results[0]);
        let waiting = false;
        for (let i = 0; i < 150; i++) {
          const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
              AND ${paymentPid!} = ANY(pg_blocking_pids(pid)) AND query LIKE '%pg_advisory_xact_lock%'
          `;
          if (Number(row.n) === 1) { waiting = true; break; }
          await new Promise(r => setTimeout(r, 20));
        }
        expect(waiting, 'la devolución espera el gate del cobro real').toBe(true);
      }, { timeout: 15000 });
      expect((await payment).status).toBe('fulfilled');
      expect(await refund).toMatchObject({ status: 'fulfilled', value: { aplicadoCxc: 300, saldoFavor: 200, total: 500 } });
      expect(await prisma.reconciliacionVenta.count({ where: { tenantId, ventaId } })).toBe(1);
      expect(await prisma.devolucionVenta.count({ where: { tenantId, ventaId } })).toBe(1);
      const bankAfter = await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: bancoId } });
      expect(Number(bankAfter.saldo) - Number(bankBefore.saldo)).toBe(200);
    }, 20000);

    it('contabiliza la venta a credito con su factura y su cuenta por cobrar', async () => {
      const before = await readSnapshot();
      const venta = await crearVenta({
        puntoDeVentaId: pvId,
        clienteId,
        turnoId,
        metodoPago: 'CREDITO',
        montoCredito: 1000,
        tipoVencimiento: 'fecha',
        fechaVencimiento: new Date(Date.now() + 86_400_000).toISOString(),
        items: [{ productoId, cantidad: 2, precioUnitario: 500 }],
      });

      const after = await readSnapshot();
      expect(after.ventas).toBe(before.ventas + 1);
      expect(after.items).toBe(before.items + 1);
      expect(after.facturas).toBe(before.facturas + 1);
      expect(after.cxcs).toHaveLength(before.cxcs.length + 1);
      expect(after.kardex).toBe(before.kardex + 1);
      expect(after.monetarySnapshots).toBe(before.monetarySnapshots + 1);
      const document = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: venta.ventaId } });
      const monetary = await prisma.temporalDocumentMoneySnapshot.findFirstOrThrow({
        where: { tenantId, kind: 'SALE', documentId: venta.ventaId, revision: 1 },
      });
      expect(monetary).toMatchObject({
        saleId: venta.ventaId, documentEffectiveAt: document.costoVentaFecha,
        originalStatus: 'ACCREDITED', originalCurrency: 'CUP', originalScale: 2,
        fxStatus: 'ACCREDITED', functionalCurrency: 'CUP', functionalScale: 4, fxBasis: 'SAME_CURRENCY', rateDecimal: null,
      });
      expect(monetary.totalMinor?.toString()).toBe('1000');
      expect(monetary.merchandiseNetMinor?.toString()).toBe('1000');
      // El costo FIFO (200) se devenga con su propio asiento, ademas del
      // asiento de la venta a credito.
      expect(after.ledger).toHaveLength(before.ledger.length + 2);
      expect(after.allocations).toHaveLength(before.allocations.length + 1);
      const allocation = await prisma.purchaseAllocation.findFirstOrThrow({
        where: { tenantId, ventaItem: { ventaId: venta.ventaId } },
        include: { compraDocumentoItem: { include: { compraDocumento: true } } },
      });
      expect(Number(allocation.costoUnitarioSnapshot)).toBe(100);
      expect(allocation.fifoMonedaOrigen).toBe(allocation.compraDocumentoItem?.compraDocumento.moneda);
      expect(allocation.fifoFechaFuente).toEqual(allocation.compraDocumentoItem?.compraDocumento.fechaCompra);
      expect(allocation.fifoMonedaFuncional).toBe('CUP');
      expect(Number(allocation.fifoCostoFuncional)).toBe(200);
      const fifoEvidence = JSON.parse(allocation.fifoEvidenciaFx ?? '{}') as {
        functionalCurrency?: string;
        fxEvidenceFingerprint?: string;
        rawConvertedAmount?: number;
      };
      expect(fifoEvidence.functionalCurrency).toBe('CUP');
      expect(fifoEvidence.fxEvidenceFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(fifoEvidence.rawConvertedAmount).toBe(200);

      const costo = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'venta_costo',
            origenId: venta.ventaId,
          },
        },
        include: { lineas: { orderBy: { orden: 'asc' } } },
      });
      expect(costo.estado).toBe('CONTABILIZADO');
      expect(costo.lineas).toHaveLength(2);
      const costoDebe = costo.lineas.reduce(
        (sum, linea) => sum.add(linea.debe),
        costo.lineas[0].debe.mul(0),
      );
      expect(costoDebe.toString()).toBe('200');

      const asiento = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'factura',
            origenId: (await prisma.factura.findFirstOrThrow({
              where: { tenantId, ventaId: venta.ventaId },
              select: { idFactura: true },
            })).idFactura,
          },
        },
        include: { lineas: { orderBy: { orden: 'asc' } } },
      });
      expect(asiento.estado).toBe('CONTABILIZADO');
      expect(asiento.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(asiento.lineas).toHaveLength(2);
      const debe = asiento.lineas.reduce(
        (sum, linea) => sum.add(linea.debe),
        asiento.lineas[0].debe.mul(0),
      );
      const haber = asiento.lineas.reduce(
        (sum, linea) => sum.add(linea.haber),
        asiento.lineas[0].haber.mul(0),
      );
      expect(debe.toString()).toBe('1000');
      expect(haber.toString()).toBe('1000');

      // La venta ya confirmada conserva inventario, documento y ledger al repetir su cobro parcial.
      const actor = userFor(userId);
      actor.planFeatures = { ...actor.planFeatures, contabilidad: true };
      const tipo = await prisma.tipoPago.findFirstOrThrow({ where: { tenantId, cuentaDefecto: bancoId } });
      const input = { ventaId: venta.ventaId, monto: 200, cuentaId: bancoId, tipoPagoId: tipo.tipoId,
        moneda: 'CUP', idempotencyKey: randomUUID() };
      const reconcile = async () => {
        // El emisor no Cash tiene un modo independiente del general (enforce).
        const previous = process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE;
        process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = 'enforce';
        try {
          return await withTestTenant(tenantId, () => AccountingReconciliationService.reconcileSale({ input, user: actor }));
        } finally {
          if (previous === undefined) delete process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE;
          else process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = previous;
        }
      };
      const beforePayment = await readSnapshot();
      const payment = await reconcile();
      const afterPayment = await readSnapshot();
      expect(afterPayment.reconciliaciones).toBe(beforePayment.reconciliaciones + 1);
      expect(Number(afterPayment.banco) - Number(beforePayment.banco)).toBe(200);
      expect(afterPayment.ledger).toEqual([...beforePayment.ledger, expect.objectContaining({
        origenTipo: 'reconciliacion_venta', origenId: payment.reconciliacionId, estado: 'CONTABILIZADO',
      })]);
      const cobro = await prisma.asiento.findUniqueOrThrow({
        where: { tenantId_origenTipo_origenId: { tenantId, origenTipo: 'reconciliacion_venta', origenId: payment.reconciliacionId } },
        include: { lineas: true },
      });
      expect(cobro.lineas.reduce((sum, linea) => sum + Number(linea.debe), 0)).toBe(200);
      expect(cobro.lineas.reduce((sum, linea) => sum + Number(linea.haber), 0)).toBe(200);
      for (const field of ['ventas', 'items', 'facturas', 'kardex', 'stock', 'allocations', 'serie'] as const) {
        expect(afterPayment[field]).toEqual(beforePayment[field]);
      }
      const factura = await prisma.factura.findFirstOrThrow({ where: { tenantId, ventaId: venta.ventaId } });
      const deuda = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { facturaId: factura.idFactura } });
      expect(Number(deuda.montoPagado)).toBe(200);
      expect(deuda.estado).toBe('PARCIAL');

      const replay = await reconcile();
      expect(replay.reconciliacionId).toBe(payment.reconciliacionId);
      expect(await readSnapshot()).toEqual(afterPayment);
    });

    it.each([
      { metodoPago: 'EFECTIVO', montoEfectivo: 500, cuentaId: bancoId },
      { metodoPago: 'TARJETA', montoTarjeta: 500, cuentaId: tarjetaId },
    ] as const)('contabiliza el contado sin vencimiento en la cuenta correcta (%o)', async ({ cuentaId, ...cobro }) => {
      const before = await readSnapshot();
      const saldoPrevio = await prisma.cuentaBancaria.findFirstOrThrow({ where: { tenantId, cuentaId } });
      const venta = await crearVenta({
        puntoDeVentaId: pvId, clienteId, turnoId, ...cobro,
        items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
      });

      const after = await readSnapshot();
      expect(after.ventas).toBe(before.ventas + 1);
      expect(after.facturas).toBe(before.facturas + 1);
      expect(after.reconciliaciones).toBe(before.reconciliaciones + 1);
      expect(after.cxcs).toEqual(before.cxcs);
      expect(Number(after.banco)).toBe(Number(before.banco) + (cuentaId === bancoId ? 500 : 0));
      const cuenta = await prisma.cuentaBancaria.findFirstOrThrow({ where: { tenantId, cuentaId } });
      expect(cuenta.saldo).toBe(saldoPrevio.saldo + 500);
      expect(await prisma.factura.findFirstOrThrow({ where: { tenantId, ventaId: venta.ventaId } }))
        .toMatchObject({ estado: 'PAGADA', fechaVencimiento: null, cuentaBancariaId: cuentaId });
      // El asiento de la venta al contado y el devengo de su costo FIFO.
      expect(after.ledger).toHaveLength(before.ledger.length + 2);

      const reconciliacion = await prisma.reconciliacionVenta.findFirstOrThrow({
        where: { tenantId, ventaId: venta.ventaId },
        select: { reconciliacionId: true, cuentaId: true },
      });
      expect(reconciliacion.cuentaId).toBe(cuentaId);
      const asiento = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'reconciliacion_venta',
            origenId: reconciliacion.reconciliacionId,
          },
        },
        include: { lineas: { orderBy: { orden: 'asc' } } },
      });
      expect(asiento.estado).toBe('CONTABILIZADO');
      expect(asiento.lineas).toHaveLength(2);
    });

    it('no concilia la venta en una cuenta incompatible con el medio o en otra moneda', async () => {
      const cuentaUsd = await prisma.cuentaBancaria.create({ data: {
        tenantId, nombreBanco: 'Caja USD', numeroCuenta: `usd-${suffix}`, tipoCuenta: 'EFECTIVO', moneda: 'USD',
      } });
      await prisma.tipoPago.create({ data: { tenantId, nombre: 'Efectivo USD', cuentaDefecto: cuentaUsd.cuentaId } });
      const before = await readSnapshot();
      for (const cuentaBancariaId of [tarjetaId, cuentaUsd.cuentaId]) {
        await expect(crearVenta({ puntoDeVentaId: pvId, clienteId, turnoId, cuentaBancariaId,
          metodoPago: 'EFECTIVO', montoEfectivo: 500, items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
        })).rejects.toMatchObject({ code: 'CONFIGURACION_COBRO_INVALIDA' });
        expect(await readSnapshot()).toEqual(before);
      }
      expect(await prisma.cuentaBancaria.findFirstOrThrow({ where: { tenantId, cuentaId: cuentaUsd.cuentaId } }))
        .toMatchObject({ saldo: 0 });
    });

    it('revierte la escritura operativa y el libro mayor cuando falla el insert del asiento', async () => {
      const before = await readSnapshot();
      await expect(
        crearVenta(
          {
            puntoDeVentaId: pvId,
            clienteId,
            turnoId,
            metodoPago: 'CREDITO',
            montoCredito: 1500,
            tipoVencimiento: 'fecha',
            fechaVencimiento: new Date(Date.now() + 86_400_000).toISOString(),
            items: [{ productoId, cantidad: 3, precioUnitario: 500 }],
          },
          ledgerFailUserId,
        ),
      ).rejects.toThrow('forced asiento failure');

      const after = await readSnapshot();
      expect(after).toEqual(before);
    });
    // Misma fixture contable: probar rollback del writer real, no de un mock.
    const datosCompra = () => ({ puntoDeVentaId: pvId, clienteId, turnoId,
      metodoPago: 'EFECTIVO', montoEfectivo: 500, tipoVencimiento: 'contra_pago',
      cuentaBancariaId: bancoId, items: [{ productoId, cantidad: 1, precioUnitario: 500 }],
    });
    async function programaConFallo() {
      return prisma.programaLealtad.create({ data: { tenantId, nombre: `L02-${randomUUID()}`, puntosPorPeso: 1e12 } });
    }
    async function limpiarPuntos(programaId: string) {
      await prisma.historialPuntos.deleteMany({ where: { tenantId, programaId } });
      await prisma.clienteLealtad.deleteMany({ where: { tenantId, programaId } });
      await prisma.programaLealtad.delete({ where: { programaId, tenantId } });
    }
    const leerPuntos = () => prisma.historialPuntos.findMany({ where: { tenantId, clienteId } });
    const leerEventos = () => prisma.eventoLealtadOutbox.findMany({ where: { tenantId }, orderBy: { tipo: 'asc' } });
    const leerCdp = () => prisma.cliente.findUniqueOrThrow({ where: { tenantId, clienteId }, select: {
      totalComprado: true, cantidadCompras: true, ultimaCompra: true,
    } });
    async function comprobarCompra(ventaId: string, antes: Awaited<ReturnType<typeof leerCdp>>) {
      const v = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId } });
      expect(v.cdpCompraProcesada).toBe(true);
      expect(await leerCdp()).toEqual({ totalComprado: (antes.totalComprado ?? 0) + v.total!,
        cantidadCompras: (antes.cantidadCompras ?? 0) + 1, ultimaCompra: v.costoVentaFecha });
    }

    it.each(['CDP sin lealtad', 'sin programa activo', 'cero puntos'])('POS cuenta %s', async (caso) => {
      const antes = await leerCdp();
      const programa = caso === 'cero puntos'
        ? await prisma.programaLealtad.create({ data: { tenantId, nombre: `CDP-${randomUUID()}`, puntosPorPeso: 0.001 } }) : null;
      try {
        const actor = caso === 'CDP sin lealtad' ? { ...userFor(userId), role: 'regularUser', tenantRole: 'manager',
          planFeatures: { ...userFor(userId).planFeatures, 'crm-cdp': true, 'lealtad-programa': false },
          permissions: new Set(['ventas.venta.registrar']) } as AuthenticatedUser : userFor(userId);
        const v = await withTestTenant(tenantId, () => VentaMutationService.create({ input: datosCompra() as never, user: actor }));
        expect(v).not.toBeNull();
        await comprobarCompra(v!.ventaId, antes);
        expect(await leerPuntos()).toEqual([]);
        expect(await leerEventos()).toEqual([]);
      } finally { if (programa) await limpiarPuntos(programa.programaId); }
    });


    it('rechaza venta positiva sin cobro; un plazo explícito genera deuda, no ingreso', async () => {
      const before = await readSnapshot();
      const { metodoPago: _metodo, montoEfectivo: _efectivo, tipoVencimiento: _vencimiento, ...input } = datosCompra();
      await expect(crearVenta(input)).rejects.toMatchObject({ code: 'COBRO_INCONSISTENTE' });
      expect(await readSnapshot()).toEqual(before);

      const venta = await crearVenta({ ...input, tipoVencimiento: 'plazo', descuento: 50 });
      const after = await readSnapshot();
      expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId: venta.ventaId, tenantId } })).toMatchObject({
        total: 450, montoEfectivo: null, montoRecibidoEfectivo: null,
      });
      const deuda = after.cxcs.find(({ id }) => !before.cxcs.some(item => item.id === id));
      expect(after.cxcs).toHaveLength(before.cxcs.length + 1);
      expect(Number(deuda?.montoDeuda)).toBe(450);
      expect(Number(deuda?.montoPagado)).toBe(0);
      expect(after.banco).toEqual(before.banco);
      expect(after.reconciliaciones).toBe(before.reconciliaciones);
    });

    it('POS: un fallo del ledger revierte incluso factura, cobro y kardex; reintento confirma todo', async () => {
      const programa = await programaConFallo();
      try {
        const before = await readSnapshot();
        const antesCdp = await leerCdp();
        await expect(crearVenta(datosCompra())).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
        expect(await readSnapshot()).toEqual(before);
        expect(await leerCdp()).toEqual(antesCdp);
        expect(await leerPuntos()).toEqual([]);
        expect(await prisma.clienteLealtad.findFirst({ where: { tenantId, clienteId } })).toBeNull();
        await prisma.programaLealtad.update({ where: { programaId: programa.programaId, tenantId }, data: { puntosPorPeso: 1 } });
        const v = await crearVenta(datosCompra());
        await comprobarCompra(v.ventaId, antesCdp);
        expect(await leerPuntos()).toEqual([expect.objectContaining({ referenciaId: v.ventaId, puntos: 5, saldoAcumulado: 5 })]);
        const after = await readSnapshot();
        expect(after.ventas).toBe(before.ventas + 1);
        expect(after.facturas).toBe(before.facturas + 1);
        expect(after.kardex).toBe(before.kardex + 1);
        expect(Number(after.banco)).toBe(Number(before.banco) + 500);
      } finally { await limpiarPuntos(programa.programaId); }
    });

    it('POS completo: cupón limitado, CDP y puntos usan el neto y revierten juntos', async () => {
      const programa = await programaConFallo();
      const cupon = await prisma.cupon.create({ data: { tenantId, codigo: `L06-${randomUUID()}`.toUpperCase(),
        tipo: 'PORCENTAJE', valor: 10, validoDesde: new Date('2020-01-01'), vecesMaximo: 1, vecesPorCliente: 1 } });
      const pv = await prisma.puntoDeVenta.findUniqueOrThrow({ where: { tenantId, pvId } });
      await prisma.puntoDeVenta.update({ where: { tenantId, pvId }, data: { cuponPolitica: 'ESTRICTA' } });
      const input = { ...datosCompra(), cuponCodigo: cupon.codigo, montoEfectivo: 450 };
      const leerCupon = () => prisma.cupon.findUniqueOrThrow({ where: { tenantId, cuponId: cupon.cuponId } });
      const usos = () => prisma.cuponUso.findMany({ where: { tenantId, cuponId: cupon.cuponId } });
      try {
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'true';
        const antes = await readSnapshot(), antesCdp = await leerCdp();
        const cotizar = () => withTestTenant(tenantId, () => VentaMutationService.cotizarCupon({
          input: { ...input, metodoPago: undefined, montoEfectivo: undefined, tipoVencimiento: "contra_pago" }, user: userFor(userId),
        }));
        expect(await cotizar()).toEqual({ total: 450, descuentoCupon: 50 });
        expect(await readSnapshot()).toEqual(antes);
        expect(await leerCdp()).toEqual(antesCdp);
        expect(await leerPuntos()).toEqual([]);
        expect(await leerCupon()).toMatchObject({ vecesUsado: 0 });
        expect(await usos()).toEqual([]);
        expect(await leerEventos()).toEqual([]);

        await expect(crearVenta(input)).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
        expect(await readSnapshot()).toEqual(antes);
        expect(await leerCdp()).toEqual(antesCdp);
        expect(await leerPuntos()).toEqual([]);
        expect(await leerCupon()).toMatchObject({ vecesUsado: 0 });
        expect(await usos()).toEqual([]);
        expect(await leerEventos()).toEqual([]);
        await prisma.programaLealtad.update({ where: { tenantId, programaId: programa.programaId }, data: { puntosPorPeso: 1 } });
        const funcion = `outbox_fail_${suffix}`, trigger = `outbox_fail_tr_${suffix}`;
        await prisma.$executeRawUnsafe(`CREATE FUNCTION "${funcion}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${tenantId}' AND NEW."tipo" = 'cupon_redimido' THEN RAISE EXCEPTION 'forced outbox failure'; END IF; RETURN NEW; END $$`);
        try {
          await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE INSERT ON "crm_evento_lealtad_outbox" FOR EACH ROW EXECUTE FUNCTION "${funcion}"()`);
          await expect(crearVenta(input)).rejects.toThrow('forced outbox failure');
          expect(await readSnapshot()).toEqual(antes);
          expect(await leerCdp()).toEqual(antesCdp);
          expect(await leerPuntos()).toEqual([]);
          expect(await usos()).toEqual([]);
          expect(await leerCupon()).toMatchObject({ vecesUsado: 0 });
          expect(await leerEventos()).toEqual([]);
        } finally {
          await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}" ON "crm_evento_lealtad_outbox"`);
          await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${funcion}"()`);
        }
        const v = await crearVenta(input);
        expect(await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: v.ventaId } })).toMatchObject({
          total: 450, descuento: 50, montoEfectivo: 450, estado: 'FACTURADA', cdpCompraProcesada: true,
        });
        const factura = await prisma.factura.findFirstOrThrow({ where: { tenantId, ventaId: v.ventaId } });
        expect([Number(factura.total), Number(factura.descuento)]).toEqual([450, 50]);
        const monetary = await prisma.temporalDocumentMoneySnapshot.findFirstOrThrow({
          where: { tenantId, kind: 'SALE', documentId: v.ventaId, revision: 1 },
        });
        expect([monetary.totalMinor?.toString(), monetary.merchandiseSubtotalMinor?.toString(),
          monetary.combinedDiscountMinor?.toString(), monetary.merchandiseNetMinor?.toString()]).toEqual(['450', '500', '50', '450']);
        expect(await usos()).toEqual([expect.objectContaining({ ventaId: v.ventaId, clienteId, descuentoAplicado: 50 })]);
        expect(await leerCupon()).toMatchObject({ vecesUsado: 1 });
        await comprobarCompra(v.ventaId, antesCdp);
        expect(await leerPuntos()).toEqual([expect.objectContaining({ referenciaId: v.ventaId, puntos: 4, saldoAcumulado: 4 })]);
        const [uso] = await usos();
        const eventos = await leerEventos();
        expect(eventos).toEqual([
          expect.objectContaining({ tipo: 'COMPRA_COMPLETADA', referenciaId: v.ventaId, datos: { totalCentavos: 450 }, estado: 'RETENIDO' }),
          expect.objectContaining({ tipo: 'cupon_redimido', referenciaId: uso.usoId, datos: { descuentoCentavos: 50 }, estado: 'RETENIDO' }),
          expect.objectContaining({ tipo: 'puntos_acumulados', referenciaId: v.ventaId, datos: { puntos: 4 }, estado: 'RETENIDO' }),
        ]);
        const after = await readSnapshot(), cdp = await leerCdp(), puntos = await leerPuntos();
        expect(after.ventas).toBe(antes.ventas + 1);
        expect(after.facturas).toBe(antes.facturas + 1);
        expect(after.kardex).toBe(antes.kardex + 1);
        expect(Number(after.banco)).toBe(Number(antes.banco) + 450);
        await expect(cotizar()).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
        await expect(crearVenta(input)).rejects.toMatchObject({ code: 'CUPON_INVALIDO' });
        expect(await readSnapshot()).toEqual(after);
        expect(await leerCdp()).toEqual(cdp);
        expect(await leerPuntos()).toEqual(puntos);
        expect(await leerEventos()).toEqual(eventos);
        expect(await usos()).toHaveLength(1);
        expect(await leerCupon()).toMatchObject({ vecesUsado: 1 });
      } finally {
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'false';
        await prisma.eventoLealtadOutbox.deleteMany({ where: { tenantId } });
        await prisma.cuponUso.deleteMany({ where: { tenantId, cuponId: cupon.cuponId } });
        await prisma.cupon.delete({ where: { tenantId, cuponId: cupon.cuponId } });
        await prisma.puntoDeVenta.update({ where: { tenantId, pvId }, data: { cuponPolitica: pv.cuponPolitica } });
        await limpiarPuntos(programa.programaId);
      }
    });

    it('PVE evidence captures direct order components without a sale or stock departure', async () => {
      const prior = await readSnapshot();
      const v = await crearVenta({ puntoDeVentaId: pvId, clienteId, turnoId, modoPedido: true,
        descuento: 50, cargoTransporte: 25, items: [{ productoId, cantidad: 1, precioUnitario: 500 }] });
      const order = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: v.ventaId } });
      const evidence = await prisma.temporalOrderMoneyEvidence.findMany({ where: { tenantId, orderId: v.ventaId } });
      expect(order).toMatchObject({ estado: 'PEDIDO', total: 475, descuento: 50, costoVentaFecha: null });
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({ source: 'PVE_DIRECT_ORDER_CREATE_V1', originalCurrency: 'CUP', originalScale: 2,
        revision: 1, sourceRecordedAt: order.createdAt, supersedesId: null });
      expect([evidence[0].totalMinor, evidence[0].merchandiseSubtotalMinor, evidence[0].combinedDiscountMinor,
        evidence[0].taxMinor, evidence[0].transportMinor].map(x => x.toFixed())).toEqual(['475', '500', '50', '0', '25']);
      expect(await prisma.temporalDocumentMoneySnapshot.count({ where: { tenantId, documentId: v.ventaId } })).toBe(0);
      const after = await readSnapshot();
      expect(after.stock).toEqual(prior.stock); expect(after.kardex).toEqual(prior.kardex); expect(after.facturas).toEqual(prior.facturas);
    });

    it('PVE evidence revises authorized discount but never creates historical provenance', async () => {
      const v = await crearVenta({ puntoDeVentaId: pvId, clienteId, turnoId, modoPedido: true,
        descuento: 50, cargoTransporte: 25, items: [{ productoId, cantidad: 1, precioUnitario: 500 }] });
      const readEvidence = (id: string) => prisma.temporalOrderMoneyEvidence.findMany({ where: { tenantId, orderId: id }, orderBy: { revision: 'asc' } });
      const [first] = await readEvidence(v.ventaId);
      const edit = (ventaId: string, data: { observaciones?: string; descuento?: number }) => withTestTenant(tenantId, () =>
        VentaMutationService.update({ input: { ventaId, ...data }, user: userFor(userId) }));
      await edit(v.ventaId, { observaciones: 'Nota sin efecto financiero' });
      expect(await readEvidence(v.ventaId)).toEqual([first]);
      await edit(v.ventaId, { descuento: 100 });
      const updated = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: v.ventaId } });
      const revisions = await readEvidence(v.ventaId);
      expect(updated).toMatchObject({ estado: 'PEDIDO', total: 425, descuento: 100, costoVentaFecha: null });
      expect(revisions).toHaveLength(2);
      expect(revisions[0]).toEqual(first);
      expect(revisions[1]).toMatchObject({ source: 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1', revision: 2,
        supersedesId: first.evidenceId, supersedesRevision: 1, sourceRecordedAt: updated.updatedAt });
      expect([revisions[1].totalMinor, revisions[1].transportMinor, revisions[1].combinedDiscountMinor].map(x => x.toFixed())).toEqual(['425', '25', '100']);
      await edit(v.ventaId, { descuento: 100 });
      expect(await readEvidence(v.ventaId)).toEqual(revisions);
      const old = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, estado: 'PEDIDO', createdAt: new Date('2025-01-01'),
        total: 475, descuento: 50, cantidad: 1, items: { create: { productoId, cantidad: 1, precioUnitario: 500, total: 500 } } } });
      await edit(old.ventaId, { descuento: 100 });
      expect(await readEvidence(old.ventaId)).toEqual([]);
      expect(await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: old.ventaId } })).toMatchObject({ total: 425, descuento: 100 });
    });

    it('PVE evidence captures confirmed delivery only and retains latest revision after invoicing', async () => {
      const v = await crearVenta({ puntoDeVentaId: pvId, clienteId, turnoId, modoPedido: true,
        descuento: 50, cargoTransporte: 25, items: [{ productoId, cantidad: 1, precioUnitario: 500 }] });
      await withTestTenant(tenantId, () => VentaMutationService.update({ input: { ventaId: v.ventaId, descuento: 100 }, user: userFor(userId) }));
      const latest = await prisma.temporalOrderMoneyEvidence.findFirstOrThrow({ where: { tenantId, orderId: v.ventaId }, orderBy: { revision: 'desc' } });
      const saleEvidence = (id: string) => prisma.temporalDocumentMoneySnapshot.findMany({ where: { tenantId, documentId: id, kind: 'SALE' } });
      expect(latest.revision).toBe(2);
      expect(await saleEvidence(v.ventaId)).toEqual([]);
      const deliver = (ventaId: string) => withTestTenant(tenantId, () => VentaLifecycleService.entregarVenta({ ventaId, user: userFor(userId) }));
      await expect(deliver(v.ventaId)).resolves.toMatchObject({ estado: 'ENTREGADA' });
      const delivered = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId: v.ventaId } });
      const evidence = await saleEvidence(v.ventaId);
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({ documentEffectiveAt: delivered.costoVentaFecha, sourceRecordedAt: latest.sourceRecordedAt,
        sourceRef: `pve-order-evidence:${latest.evidenceId}:2:${latest.evidenceFingerprint}`, originalCurrency: 'CUP', originalScale: 2,
        originalStatus: 'ACCREDITED', fxBasis: 'SAME_CURRENCY' });
      expect([evidence[0].totalMinor, evidence[0].combinedDiscountMinor, evidence[0].transportMinor].map(x => x?.toFixed())).toEqual(['425', '100', '25']);
      await expect(deliver(v.ventaId)).rejects.toMatchObject({ code: 'ESTADO_INVALIDO' });
      await withTestTenant(tenantId, () => VentaLifecycleService.facturarVenta({ ventaId: v.ventaId, user: userFor(userId),
        input: { metodoPago: 'EFECTIVO', montoEfectivo: 425, tipoVencimiento: 'contra_pago', cuentaBancariaId: bancoId } }));
      expect(await saleEvidence(v.ventaId)).toEqual(evidence);
      const old = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, estado: 'PEDIDO', createdAt: new Date('2025-01-01'),
        total: 500, descuento: 0, cantidad: 1, items: { create: { productoId, cantidad: 1, precioUnitario: 500, total: 500 } } } });
      await expect(deliver(old.ventaId)).resolves.toMatchObject({ estado: 'ENTREGADA' });
      expect(await saleEvidence(old.ventaId)).toEqual([]);
    });

    it('pedido: no otorga al crear, rollback de entrega fallida, reintento y facturación sin duplicación', async () => {
      const programa = await programaConFallo();
      try {
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'true';
        const antesCdp = await leerCdp();
        const v = await crearVenta({ ...datosCompra(), modoPedido: true });
        expect(await leerCdp()).toEqual(antesCdp);
        // Pedido anterior al despliegue del marcador, todavía elegible al entregar.
        await prisma.venta.update({ where: { tenantId, ventaId: v.ventaId }, data: { cdpCompraProcesada: null } });
        expect(await leerPuntos()).toEqual([]);
        expect(await leerEventos()).toEqual([]);
        const before = await readSnapshot();
        const priorOrderEvidence = await prisma.temporalOrderMoneyEvidence.findMany({ where: { tenantId, orderId: v.ventaId } });
        const entregar = () => withTestTenant(tenantId, () => VentaLifecycleService.entregarVenta({ ventaId: v.ventaId, user: userFor(userId) }));
        await expect(entregar()).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
        expect(await readSnapshot()).toEqual(before);
        expect(await prisma.temporalOrderMoneyEvidence.findMany({ where: { tenantId, orderId: v.ventaId } })).toEqual(priorOrderEvidence);
        expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId: v.ventaId } })).toMatchObject({ estado: 'PEDIDO', costoVentaFecha: null, cdpCompraProcesada: null });
        expect(await leerCdp()).toEqual(antesCdp);
        expect(await leerPuntos()).toEqual([]);
        expect(await leerEventos()).toEqual([]);
        await prisma.programaLealtad.update({ where: { programaId: programa.programaId, tenantId }, data: { puntosPorPeso: 1 } });
        await expect(entregar()).resolves.toMatchObject({ estado: 'ENTREGADA' });
        await comprobarCompra(v.ventaId, antesCdp);
        const cdpEntregado = await leerCdp();
        await expect(entregar()).rejects.toMatchObject({ code: 'ESTADO_INVALIDO' });
        const eventos = await leerEventos();
        expect(eventos).toEqual([
          expect.objectContaining({ tipo: 'COMPRA_COMPLETADA', referenciaId: v.ventaId, datos: { totalCentavos: 500 }, estado: 'RETENIDO' }),
          expect.objectContaining({ tipo: 'puntos_acumulados', referenciaId: v.ventaId, datos: { puntos: 5 }, estado: 'RETENIDO' }),
        ]);
        const historial = await leerPuntos();
        expect(historial).toEqual([expect.objectContaining({ referenciaId: v.ventaId, puntos: 5, saldoAcumulado: 5 })]);
        await withTestTenant(tenantId, () => VentaLifecycleService.facturarVenta({ ventaId: v.ventaId,
          user: userFor(userId), input: { metodoPago: 'EFECTIVO', montoEfectivo: 500, tipoVencimiento: 'contra_pago', cuentaBancariaId: bancoId } }));
        expect(await leerPuntos()).toEqual(historial);
        expect(await leerEventos()).toEqual(eventos);
        expect(await leerCdp()).toEqual(cdpEntregado);
        expect(await prisma.clienteLealtad.findFirst({ where: { tenantId, clienteId } })).toMatchObject({ saldoPuntos: 5, puntosGanados: 5 });
      } finally {
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'false';
        await prisma.eventoLealtadOutbox.deleteMany({ where: { tenantId } });
        await limpiarPuntos(programa.programaId);
      }
    });

    it('cashback POS real: cobro intacto, rollback del outbox, devolución fiscal y replay', async () => {
      const flag = process.env.CRM_CASHBACK_PUNTOS_ENABLED;
      const programa = await prisma.programaLealtad.create({ data: { tenantId, nombre: 'Cashback fixture',
        puntosPorPeso: 1, monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 } });
      const cupon = await prisma.cupon.create({ data: { tenantId, codigo: 'CASHBACK-FIXTURE',
        tipo: 'CASHBACK_PUNTOS', valor: 10, validoDesde: new Date(0), vecesMaximo: 1 } });
      const pv = await prisma.puntoDeVenta.findUniqueOrThrow({ where: { tenantId, pvId } });
      const funcion = `cashback_fail_${suffix}`, trigger = `cashback_fail_tr_${suffix}`;
      try {
        process.env.CRM_CASHBACK_PUNTOS_ENABLED = 'true';
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'true';
        await prisma.puntoDeVenta.update({ where: { tenantId, pvId }, data: { cuponPolitica: 'ESTRICTA' } });
        const input = { ...datosCompra(), cuponCodigo: cupon.codigo };
        const antes = await readSnapshot(), antesCdp = await leerCdp();
        const usos = () => prisma.cuponUso.findMany({ where: { tenantId, cuponId: cupon.cuponId }, include: { cashbackLineas: true } });
        const cotizar = () => withTestTenant(tenantId, () => VentaMutationService.cotizarCupon({
          input: { ...input, montoEfectivo: undefined, metodoPago: undefined, tipoVencimiento: 'contra_pago' }, user: userFor(userId),
        }));
        expect(await cotizar()).toEqual({ total: 500, descuentoCupon: 0, cashbackPuntos: 50 });
        expect(await readSnapshot()).toEqual(antes);
        expect(await usos()).toEqual([]);
        const confirmar = () => crearVenta({ ...input, cashbackPuntosEsperados: 50 });
        await prisma.$executeRawUnsafe(`CREATE FUNCTION "${funcion}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${tenantId}' AND NEW."tipo" = 'cashback_acumulado' THEN RAISE EXCEPTION 'forced cashback outbox failure'; END IF; RETURN NEW; END $$`);
        await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE INSERT ON "crm_evento_lealtad_outbox" FOR EACH ROW EXECUTE FUNCTION "${funcion}"()`);
        try {
          await expect(confirmar()).rejects.toThrow('forced cashback outbox failure');
          expect(await readSnapshot()).toEqual(antes);
          expect(await leerCdp()).toEqual(antesCdp);
          expect(await usos()).toEqual([]);
          expect(await prisma.cuponCashbackLinea.count({ where: { tenantId } })).toBe(0);
          expect(await leerPuntos()).toEqual([]);
          expect(await leerEventos()).toEqual([]);
          expect(await prisma.cupon.findUniqueOrThrow({ where: { tenantId, cuponId: cupon.cuponId } })).toMatchObject({ vecesUsado: 0 });
        } finally {
          await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}" ON "crm_evento_lealtad_outbox"`);
          await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${funcion}"()`);
        }
        const { ventaId } = await confirmar();
        const venta = await prisma.venta.findUniqueOrThrow({ where: { tenantId, ventaId }, include: { items: true } });
        expect(venta).toMatchObject({ total: 500, descuento: 0, montoEfectivo: 500, estado: 'FACTURADA' });
        const factura = await prisma.factura.findFirstOrThrow({ where: { tenantId, ventaId } });
        expect([Number(factura.total), Number(factura.descuento)]).toEqual([500, 0]);
        expect(await usos()).toMatchObject([{ descuentoAplicado: 0, cashbackPuntos: 50, cashbackProgramaId: programa.programaId,
          cashbackBaseCentavos: 500, cashbackRecompensaCentavos: 50, cashbackLineas: [{ ventaItemId: venta.items[0].id,
            cantidadOriginal: 1, baseElegibleCentavos: 500 }] }]);
        await comprobarCompra(ventaId, antesCdp);
        expect(await leerPuntos()).toEqual(expect.arrayContaining([
          expect.objectContaining({ tipo: 'COMPRA', puntos: 5 }), expect.objectContaining({ tipo: 'CASHBACK', puntos: 50, saldoAcumulado: 55 }),
        ]));
        expect(await leerEventos()).toEqual(expect.arrayContaining([expect.objectContaining({
          tipo: 'cashback_acumulado', datos: { puntos: 50, recompensaCentavos: 50, moneda: 'CUP' }, estado: 'RETENIDO',
        })]));
        // Reversión histórica incluso tras desactivar el flag y cambiar los parámetros del programa.
        process.env.CRM_CASHBACK_PUNTOS_ENABLED = 'false';
        await prisma.programaLealtad.update({ where: { tenantId, programaId: programa.programaId }, data: { valorCanje: 500 } });
        const datosDev = { ventaId, items: [{ ventaItemId: venta.items[0].id, cantidad: 1 }],
          motivo: 'Fixture cashback', preferenciaFinanciera: 'SALDO_FAVOR' as const, idempotencyKey: randomUUID() };
        const devolver = () => withTestTenant(tenantId, () => DevolucionVentaService.registrar({ input: datosDev, user: userFor(userId) }));
        await devolver();
        await devolver();
        expect(await prisma.devolucionVenta.findMany({ where: { tenantId, ventaId }, include: { facturaNotaCredito: true } })).toMatchObject([
          { total: 500, montoSaldoFavor: 500, facturaNotaCredito: { tipoDocumento: 'NOTA_CREDITO' } },
        ]);
        expect(await leerPuntos()).toEqual(expect.arrayContaining([
          expect.objectContaining({ tipo: 'REVERSO_COMPRA', puntos: -5 }), expect.objectContaining({ tipo: 'REVERSO_CASHBACK', puntos: -50 }),
        ]));
        expect(await leerPuntos()).toHaveLength(4);
        expect(await prisma.clienteLealtad.findFirst({ where: { tenantId, clienteId } })).toMatchObject({ saldoPuntos: 0, puntosGanados: 55 });
        expect(await leerCdp()).toMatchObject({
          totalComprado: antesCdp.totalComprado ?? 0,
          cantidadCompras: antesCdp.cantidadCompras ?? 0,
        });
        expect(await leerEventos()).toEqual(expect.arrayContaining([expect.objectContaining({
          tipo: 'cashback_revertido', datos: { puntos: -50, moneda: 'CUP' }, estado: 'RETENIDO',
        })]));
        expect(await prisma.cupon.findUniqueOrThrow({ where: { tenantId, cuponId: cupon.cuponId } })).toMatchObject({ vecesUsado: 1 });
      } finally {
        if (flag === undefined) delete process.env.CRM_CASHBACK_PUNTOS_ENABLED;
        else process.env.CRM_CASHBACK_PUNTOS_ENABLED = flag;
        process.env.CRM_LOYALTY_OUTBOX_ENABLED = 'false';
        await prisma.eventoLealtadOutbox.deleteMany({ where: { tenantId } });
        await prisma.cuponCashbackLinea.deleteMany({ where: { tenantId } });
        await prisma.cuponUso.deleteMany({ where: { tenantId, cuponId: cupon.cuponId } });
        await prisma.cupon.delete({ where: { tenantId, cuponId: cupon.cuponId } });
        await prisma.puntoDeVenta.update({ where: { tenantId, pvId }, data: { cuponPolitica: pv.cuponPolitica } });
        await limpiarPuntos(programa.programaId);
      }
    });
  },
);
