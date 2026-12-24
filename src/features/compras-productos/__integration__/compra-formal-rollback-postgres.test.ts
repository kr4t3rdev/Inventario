/**
 * @description Test de integración real del rollback físico formal de la compra
 * de productos (R6.1, familia comercial).
 *
 * La compra abre varias escrituras operativas —documento, línea, stock, kardex,
 * historial de costo, gasto, cuenta por pagar y, con pago completo, la
 * reconciliación y el movimiento de tesorería— y todas comparten transacción
 * con el asiento formal `COMPRA_CREDITO`. El test comprueba, en modo
 * `enforce`, que el fallo del insert del asiento revierte el conjunto completo.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import {
  seedPlanContable,
  seedPlantillasGlobales,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({
  getCurrentUser: async () => auth.user,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { createCompraProductoAction } = await import('@/features/compras-productos/actions');

const suffix = randomUUID().replaceAll('-', '');
const tenantId = `formal_compra_${suffix}`;
const userId = `formal_user_${suffix}`;
const ledgerFailUserId = `formal_ledger_fail_${suffix}`;
const paymentFailUserId = `formal_payment_fail_${suffix}`;
const bancoId = `formal_compra_bank_${suffix}`;
const ledgerFailureFunction = `formal_compra_ledger_failure_${suffix}`;
const ledgerFailureTrigger = `formal_compra_ledger_trigger_${suffix}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;
const previousNonCashMode = process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE;

let productoId = '';
let proveedorId = '';
let tipoPagoId = '';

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
    role: 'regularUser',
    isActive: true,
    tenantId,
    tenantRole: 'manager',
    planFeatures: { contabilidad: true, 'cuentas-pagar': true },
  } as unknown as AuthenticatedUser;
}

/**
 * @description Registra la compra de productos dentro del contexto del tenant.
 * @param {Record<string, unknown>} input - Payload de la compra.
 * @param {string} actorId - Actor que ejecuta la operación.
 * @returns {Promise<{ success: boolean; error?: { message?: string } }>} Respuesta de la action.
 */
async function registrarCompra(input: Record<string, unknown>, actorId = userId) {
  auth.user = userFor(actorId);
  return createCompraProductoAction(input as never);
}

/**
 * @description Captura el estado operativo y el libro mayor para comparar
 * antes/después del failpoint.
 * @returns {Promise<object>} Fotografía del estado persistido del tenant.
 */
async function readSnapshot() {
  const [
    documentos,
    lineas,
    stock,
    kardex,
    costos,
    gastos,
    cxps,
    reconciliaciones,
    banco,
    asientos,
    lineasContables,
  ] = await Promise.all([
    prisma.compraDocumento.count({ where: { tenantId } }),
    prisma.compraDocumentoItem.count({ where: { tenantId } }),
    prisma.stockUbicacion.findMany({
      where: { tenantId },
      select: { productoId: true, cantidad: true, cantidadDisponible: true },
      orderBy: { productoId: 'asc' },
    }),
    prisma.stockMoveLine.count({ where: { tenantId } }),
    prisma.productoCostHistory.count({ where: { productoId } }),
    prisma.gastoCompra.count({ where: { tenantId } }),
    prisma.cuentaPorPagar.count({ where: { tenantId } }),
    prisma.reconciliacionGasto.count({ where: { tenantId } }),
    prisma.cuentaBancaria.findUniqueOrThrow({
      where: { cuentaId: bancoId },
      select: { saldo: true },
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
  ]);
  return {
    documentos,
    lineas,
    kardex,
    costos,
    gastos,
    cxps,
    reconciliaciones,
    lineasContables,
    banco: banco.saldo.toString(),
    stock: stock.map((row) => ({
      productoId: row.productoId,
      cantidad: row.cantidad,
      disponible: row.cantidadDisponible,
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
  'rollback fisico formal de la compra de productos en PostgreSQL aislado',
  { timeout: 120_000 },
  () => {
    beforeAll(async () => {
      process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
      process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = 'enforce';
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
          nombre: `formal-compra-${suffix}`,
          slug: `formal-compra-${suffix}`,
        },
      });
      // Los actores existen como usuarios reales: el kardex los referencia por
      // clave foranea y el trigger los distingue por su identificador.
      for (const actorId of [userId, ledgerFailUserId, paymentFailUserId]) {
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
          features: { 'contabilidad-formal': true },
        },
      });

      const proveedor = await prisma.vendor.create({
        data: { nombre: `Proveedor ${suffix}`, tenantId },
      });
      proveedorId = proveedor.vendorId;
      await prisma.cuentaBancaria.create({
        data: {
          cuentaId: bancoId,
          tenantId,
          nombreBanco: `formal-compra-bank-${suffix}`,
          numeroCuenta: `compra-${suffix}`,
          tipoCuenta: 'EFECTIVO',
          moneda: 'CUP',
          saldo: 1000,
        },
      });
      const tipoPago = await prisma.tipoPago.create({
        data: {
          tenantId,
          nombre: `Efectivo ${suffix}`,
          requiereCuenta: true,
          cuentaDefecto: bancoId,
        },
      });
      tipoPagoId = tipoPago.tipoId;
      const categoria = await prisma.categoria.create({
        data: { nombre: `Cat ${suffix}`, tenantId },
      });
      const almacen = await prisma.almacen.create({
        data: { nombre: `Alm ${suffix}`, tenantId },
      });
      const producto = await prisma.producto.create({
        data: {
          nombre: `Prod ${suffix}`,
          precioCosto: 100,
          precioVenta: 500,
          stock: 0,
          tenant: { connect: { tenantId } },
          categoria: { connect: { catId: categoria.catId } },
          almacen: { connect: { almacenId: almacen.almacenId } },
        },
      });
      productoId = producto.id;

      await prisma.$executeRawUnsafe(
        `CREATE FUNCTION public."${ledgerFailureFunction}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${tenantId}' AND (NEW."createdBy" = '${ledgerFailUserId}' OR (NEW."createdBy" = '${paymentFailUserId}' AND NEW."origenTipo" = 'reconciliacion_gasto')) THEN RAISE EXCEPTION 'forced asiento failure' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$`,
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
      if (previousNonCashMode === undefined) delete process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE;
      else process.env.CONTABILIDAD_FORMAL_NO_CASH_MODE = previousNonCashMode;
      auth.user = null;
    });

    it('contabiliza la compra con su asiento formal y su cuenta por pagar', async () => {
      const before = await readSnapshot();
      const resultado = await registrarCompra({
        proveedorId,
        numeroFactura: `FA-${suffix}-OK`,
        formaPago: 'PAGO_COMPLETO',
        estado: 'PAGADA',
        cuentaId: bancoId,
        tipoPagoId,
        items: [{ productoId, cantidad: 3, precioCosto: 100 }],
      });

      expect(resultado.success).toBe(true);
      const after = await readSnapshot();
      expect(after.documentos).toBe(before.documentos + 1);
      expect(after.lineas).toBe(before.lineas + 1);
      expect(after.kardex).toBe(before.kardex + 1);
      // El costo unitario no cambia (100), asi que no hay historial de costo.
      expect(after.costos).toBe(before.costos);
      expect(after.gastos).toBe(before.gastos + 1);
      expect(after.cxps).toBe(before.cxps + 1);
      expect(after.reconciliaciones).toBe(before.reconciliaciones + 1);
      expect(Number(after.banco)).toBe(Number(before.banco) - 300);
      expect(after.ledger).toHaveLength(before.ledger.length + 2);
      expect(after.ledger.slice(before.ledger.length).map((entry) => entry.origenTipo))
        .toEqual(['reconciliacion_gasto', 'compra_documento']);

      const documento = await prisma.compraDocumento.findFirstOrThrow({
        where: { tenantId, numeroFactura: `FA-${suffix}-OK` },
        select: { compraDocumentoId: true },
      });
      const asiento = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'compra_documento',
            origenId: documento.compraDocumentoId,
          },
        },
        include: { lineas: { orderBy: { orden: 'asc' }, include: { cuenta: true } } },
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
      expect(debe.toString()).toBe('300');
      expect(haber.toString()).toBe('300');
      expect(asiento.lineas.map((linea) => [linea.cuenta.codigo, linea.debe.toString(), linea.haber.toString()]))
        .toEqual([['1.3.01', '300', '0'], ['2.1.01', '0', '300']]);

      const pago = await prisma.asiento.findUniqueOrThrow({
        where: { asientoId: after.ledger[before.ledger.length].id },
        include: { lineas: { orderBy: { orden: 'asc' }, include: { cuenta: true } } },
      });
      expect(pago.estado).toBe('CONTABILIZADO');
      expect(asiento.hashAnterior).toBe(pago.hash);
      expect(pago.lineas.map((linea) => [linea.cuenta.codigo, linea.debe.toString(), linea.haber.toString()]))
        .toEqual([['2.1.01', '300', '0'], ['1.1.01', '0', '300']]);
    });

    it('231 conserva evidencia de compra extranjera para la devolución y replay', async () => {
      const { crearDevolucionCompraAction, completarDevolucionCompraAction } = await import('../devoluciones');
      const { recolectarCandidatos } = await import('@/features/contabilidad-formal/services/replay-source-collector');
      const numeroFactura = `FA-${suffix}-FX`;
      const purchase = await registrarCompra({
        proveedorId, numeroFactura, formaPago: 'PAGO_PARCIAL', estado: 'PENDIENTE',
        moneda: 'USD', tasaCambio: 20,
        items: [{ productoId, cantidad: 2, precioCosto: 50 }],
      });
      expect(purchase.success).toBe(true);
      const document = await prisma.compraDocumento.findFirstOrThrow({
        where: { tenantId, numeroFactura }, include: { items: true, cuentaPorPagar: true },
      });
      const original = await prisma.asiento.findFirstOrThrow({
        where: { tenantId, origenTipo: 'compra_documento', origenId: document.compraDocumentoId },
        include: { lineas: true },
      });
      expect(original.lineas.map(l => l.debe.toString())).toContain('2000');
      const payable = document.cuentaPorPagar!;
      expect.soft(payable.tasaCambio?.toString()).toBe('20');
      expect.soft(payable.monedaOriginal).toBe('USD');
      expect.soft(payable.monedaFuncional).toBe('CUP');
      expect.soft(payable.montoDeudaFuncional?.toString()).toBe('2000');
      expect.soft(payable.fxEvidenceFingerprint).toBe(original.lineas[0].fxEvidenceFingerprint);
      const pending = await crearDevolucionCompraAction({
        compraDocumentoId: document.compraDocumentoId, formaImputacion: 'IMPUTACION_CXP',
        items: [{ compraDocumentoItemId: document.items[0].compraDocumentoItemId, cantidad: 1 }],
      });
      if (!pending.success) throw new Error(pending.error.message);
      const completed = await completarDevolucionCompraAction(pending.data.devolucionId);
      expect(completed.success).toBe(true);
      const after = await prisma.cuentaPorPagar.findUniqueOrThrow({ where: { cuentaPorPagarId: payable.cuentaPorPagarId } });
      expect(after.montoDeuda.toString()).toBe('50');
      expect(after.montoDeudaFuncional?.toString()).toBe('1000');
      expect(after.fxEvidenceFingerprint).toBe(payable.fxEvidenceFingerprint);
      const candidates = await recolectarCandidatos(tenantId);
      const recognized = candidates.find(c => c.origenTipo === 'compra_documento' && c.origenId === document.compraDocumentoId);
      const returned = candidates.find(c => c.origenTipo === 'devolucion_compra' && c.origenId === pending.data.devolucionId);
      expect(recognized?.causaOmision).toBeUndefined();
      expect(recognized?.evento.montoFuncional).toBe(2000);
      expect(returned?.causaOmision).toBeUndefined();
      expect(returned?.evento.montoFuncional).toBe(1000);
      expect(await prisma.asiento.count({ where: { tenantId, origenTipo: 'devolucion_compra', origenId: pending.data.devolucionId } })).toBe(1);
    });

    it('231 no reconstruye tasas de una compra histórica sin evidencia', async () => {
      const { crearDevolucionCompraAction, completarDevolucionCompraAction } = await import('../devoluciones');
      const { recolectarCandidatos } = await import('@/features/contabilidad-formal/services/replay-source-collector');
      const expense = await prisma.gastoCompra.create({
        data: { tenantId, productoId, vendorId: proveedorId, cantidad: 1, precioUnitario: 50, total: 50 },
      });
      const payable = await prisma.cuentaPorPagar.create({
        data: { tenantId, proveedorId, gastoCompraId: expense.gastoCompraId, tipo: 'compra', estado: 'PENDIENTE', numeroFactura: `FA-${suffix}-HIST`,
          montoDeuda: 50, saldoPendiente: 50, moneda: 'USD' },
      });
      const document = await prisma.compraDocumento.create({
        data: { tenantId, proveedorId, gastoCompraId: expense.gastoCompraId, cuentaPorPagarId: payable.cuentaPorPagarId, formaPago: 'PAGO_PARCIAL',
          estado: 'PENDIENTE', moneda: 'USD', total: 50,
          items: { create: [{ tenantId, productoId, cantidad: 1, precioUnitario: 50, totalLinea: 50 }] } },
        include: { items: true },
      });
      auth.user = userFor(userId);
      const candidates = await recolectarCandidatos(tenantId);
      expect(candidates.find(c => c.origenTipo === 'compra_documento' && c.origenId === document.compraDocumentoId)?.causaOmision)
        .toBe('TASA_CAMBIO_NO_PERSISTIDA');
      const pending = await crearDevolucionCompraAction({
        compraDocumentoId: document.compraDocumentoId, formaImputacion: 'IMPUTACION_CXP',
        items: [{ compraDocumentoItemId: document.items[0].compraDocumentoItemId, cantidad: 1 }],
      });
      if (!pending.success) throw new Error(pending.error.message);
      const before = await readSnapshot();
      expect((await completarDevolucionCompraAction(pending.data.devolucionId)).success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
      expect((await prisma.devolucionCompra.findUniqueOrThrow({ where: { devolucionId: pending.data.devolucionId } })).estado).toBe('PENDIENTE');
    });

    it('revierte la escritura operativa y el libro mayor cuando falla el insert del asiento', async () => {
      const before = await readSnapshot();
      const resultado = await registrarCompra(
        {
          proveedorId,
          numeroFactura: `FA-${suffix}-FAIL`,
          formaPago: 'PAGO_COMPLETO',
          estado: 'PAGADA',
          cuentaId: bancoId,
          tipoPagoId,
          items: [{ productoId, cantidad: 5, precioCosto: 100 }],
        },
        ledgerFailUserId,
      );

      expect(resultado.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
    });

    it('revierte la compra y su asiento cuando falla el asiento del pago', async () => {
      const before = await readSnapshot();
      const resultado = await registrarCompra({
        proveedorId,
        numeroFactura: `FA-${suffix}-PAY-FAIL`,
        formaPago: 'PAGO_COMPLETO',
        estado: 'PAGADA',
        cuentaId: bancoId,
        tipoPagoId,
        items: [{ productoId, cantidad: 5, precioCosto: 100 }],
      }, paymentFailUserId);

      expect(resultado.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
    });
  },
);
