/**
 * @description Test de integración real del rollback físico formal de la
 * producción (R6.1, familia de producción).
 *
 * Completar una orden de producción reclasifica el costo histórico consumido
 * hacia el producto terminado (`PRODUCCION_SALIDA`) en la misma transacción
 * que termina la orden, incrementa el stock del producto final y deja su
 * movimiento en el kardex. El test comprueba, en modo `enforce`, que el fallo
 * del insert del asiento revierte el conjunto completo.
 */
import { NextRequest } from 'next/server';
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
vi.mock('@/lib/auth-middleware', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/auth-middleware')>(),
  withAuthPost: (fn: (request: NextRequest, context: unknown, user: AuthenticatedUser | null) => unknown) =>
    (request: NextRequest, context: unknown) => fn(request, context, auth.user),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { aprobarOrdenProduccionAction, completarOrdenProduccionAction, cancelarOrdenProduccionAction } = await import('@/features/produccion/actions');
const { POST: aprobarHttp } = await import('@/app/api/produccion/ordenes/[id]/aprobar/route');
const { POST: completarHttp } = await import('@/app/api/produccion/ordenes/[id]/completar/route');
const { POST: cancelarHttp } = await import('@/app/api/produccion/ordenes/[id]/cancelar/route');

const { recolectarCandidatos } = await import(
  '@/features/contabilidad-formal/services/replay-source-collector'
);

const suffix = randomUUID().replaceAll('-', '');
const tenantId = `formal_produccion_${suffix}`;
const userId = `formal_user_${suffix}`;
const ledgerFailUserId = `formal_ledger_fail_${suffix}`;
const ledgerFailureFunction = `formal_produccion_ledger_failure_${suffix}`;
const ledgerFailureTrigger = `formal_produccion_ledger_trigger_${suffix}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;

let recetaId = '';
let productoFinalId = '';
let almacenId = '';
let ingredientProductoId = '';
let ordenCounter = 0;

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
    planFeatures: { produccion: true, inventario: true },
  } as unknown as AuthenticatedUser;
}

/**
 * @description Captura el estado de la producción, el stock y el libro mayor
 * para comparar antes/despues del failpoint.
 * @returns {Promise<object>} Fotografia del estado persistido del tenant.
 */
async function readSnapshot() {
  const [ordenes, historial, ubicaciones, detalles, kardex, asientos, lineas] = await Promise.all([
    prisma.ordenProduccion.findMany({
      where: { tenantId },
	      select: {
	        ordenProduccionId: true,
	        estado: true,
	        costoMateriales: true,
	        fechaContabilizacion: true,
	      },
      orderBy: { ordenProduccionId: 'asc' },
    }),
    prisma.ordenProduccionHistorial.count({ where: { tenantId } }),
    prisma.stockUbicacion.findMany({
      where: { tenantId },
      select: {
        productoId: true,
        tipoUbicacion: true,
        ubicacionId: true,
        cantidad: true,
        cantidadDisponible: true,
      },
      orderBy: [{ productoId: 'asc' }, { tipoUbicacion: 'asc' }, { ubicacionId: 'asc' }],
    }),
    prisma.stockUbicacionDetalle.findMany({
      where: { tenantId },
      select: {
        productoId: true,
        almacenId: true,
        ubicacionHijaId: true,
        cantidad: true,
        cantidadDisponible: true,
      },
      orderBy: [{ productoId: 'asc' }, { ubicacionHijaId: 'asc' }],
    }),
    prisma.stockMoveLine.findMany({
      where: { tenantId },
      select: {
        productoId: true,
        tipoOrigen: true,
        origenId: true,
        secuencia: true,
        cantidad: true,
        costoUnitario: true,
      },
      orderBy: [{ origenId: 'asc' }, { secuencia: 'asc' }],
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
    ordenes: ordenes.map((row) => ({
      id: row.ordenProduccionId,
	      estado: row.estado,
	      costoMateriales: row.costoMateriales,
	      fechaContabilizacion: row.fechaContabilizacion?.toISOString() ?? null,
    })),
    historial,
    ubicaciones: ubicaciones.map((row) => ({
      productoId: row.productoId,
      tipoUbicacion: row.tipoUbicacion,
      ubicacionId: row.ubicacionId,
      cantidad: row.cantidad,
      cantidadDisponible: row.cantidadDisponible,
    })),
    detalles: detalles.map((row) => ({
      productoId: row.productoId,
      almacenId: row.almacenId,
      ubicacionHijaId: row.ubicacionHijaId,
      cantidad: row.cantidad,
      cantidadDisponible: row.cantidadDisponible,
    })),
    kardex: kardex.map((row) => ({
      productoId: row.productoId,
      tipoOrigen: row.tipoOrigen,
      origenId: row.origenId,
      secuencia: row.secuencia,
      cantidad: row.cantidad,
      costoUnitario: row.costoUnitario,
    })),
    lineas,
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
  'rollback fisico formal de la produccion en PostgreSQL aislado',
  { timeout: 120_000 },
  () => {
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

      await prisma.tenant.create({
        data: {
          tenantId,
          nombre: `formal-produccion-${suffix}`,
          slug: `formal-produccion-${suffix}`,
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
          features: { 'contabilidad-formal': true },
        },
      });

      const categoria = await prisma.categoria.create({
        data: { nombre: `Cat ${suffix}`, tenantId },
      });
      const almacen = await prisma.almacen.create({
        data: { nombre: `Alm ${suffix}`, tenantId },
      });
      almacenId = almacen.almacenId;
      const ingrediente = await prisma.producto.create({
        data: {
          nombre: `Ingrediente ${suffix}`,
          precioCosto: 100,
          precioVenta: 150,
          stock: 60,
          tenant: { connect: { tenantId } },
          categoria: { connect: { catId: categoria.catId } },
          almacen: { connect: { almacenId: almacen.almacenId } },
        },
      });
      ingredientProductoId = ingrediente.id;
      const productoFinal = await prisma.producto.create({
        data: {
          nombre: `Producto final ${suffix}`,
          precioCosto: 0,
          precioVenta: 400,
          stock: 0,
          tenant: { connect: { tenantId } },
          categoria: { connect: { catId: categoria.catId } },
          almacen: { connect: { almacenId: almacen.almacenId } },
        },
      });
      productoFinalId = productoFinal.id;
      await prisma.stockUbicacion.create({
        data: {
          tenantId,
          productoId: ingrediente.id,
          tipoUbicacion: 'almacen',
          ubicacionId: almacen.almacenId,
          cantidad: 60,
          cantidadDisponible: 60,
        },
      });
      // La receta se escribe con el cliente Prisma: el esquema y la base ya
      // coinciden en el tipo de `costoUnitario` (Float / DOUBLE PRECISION).
      const receta = await prisma.receta.create({
        data: {
          recetaId: `formal-receta-${suffix}`,
          tenantId,
          nombre: `Receta ${suffix}`,
          rendimiento: 1,
          productoId: productoFinal.id,
          updatedAt: new Date(),
        },
      });
      recetaId = receta.recetaId;
      await prisma.recetaIngrediente.create({
        data: {
          id: `formal-receta-ingrediente-${suffix}`,
          recetaId,
          tenantId,
          productoId: ingrediente.id,
          cantidad: 2,
          desperdicio: 0,
          updatedAt: new Date(),
        },
      });

      await prisma.$executeRawUnsafe(
        `CREATE FUNCTION public."${ledgerFailureFunction}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."tenantId" = '${tenantId}' AND NEW."createdBy" LIKE 'formal_ledger_fail_%' THEN RAISE EXCEPTION 'forced asiento failure' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER "${ledgerFailureTrigger}" BEFORE INSERT ON public."asientos" FOR EACH ROW EXECUTE FUNCTION public."${ledgerFailureFunction}"()`,
      );
    }, 120_000);

    afterAll(async () => {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${ledgerFailureTrigger}" ON public."asientos"`,
      );
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public."${ledgerFailureFunction}"()`);
      await prisma.$executeRawUnsafe(
        'ALTER TABLE "StockMoveLine" DISABLE TRIGGER "stock_move_line_no_delete"',
      );
      try {
        await prisma.stockMoveLine.deleteMany({ where: { tenantId } });
      } finally {
        await prisma.$executeRawUnsafe(
          'ALTER TABLE "StockMoveLine" ENABLE TRIGGER "stock_move_line_no_delete"',
        );
      }
      await prisma.stockUbicacionDetalle.deleteMany({ where: { tenantId } });
      await prisma.stockUbicacion.deleteMany({ where: { tenantId } });
      await prisma.asientoLinea.deleteMany({ where: { tenantId } });
      await prisma.asiento.deleteMany({ where: { tenantId } });
      await prisma.auditoriaPeriodo.deleteMany({ where: { tenantId } });
      await prisma.periodoContable.deleteMany({ where: { tenantId } });
      await prisma.periodoCache.deleteMany({ where: { tenantId } });
      await prisma.ordenProduccionHistorial.deleteMany({ where: { tenantId } });
      await prisma.ordenProduccion.deleteMany({ where: { tenantId } });
      await prisma.recetaIngrediente.deleteMany({ where: { tenantId } });
      await prisma.receta.deleteMany({ where: { tenantId } });
      await prisma.tenantAccountingPolicy.deleteMany({ where: { tenantId } });
      await prisma.cuentaRolTenant.deleteMany({ where: { tenantId } });
      await prisma.diario.deleteMany({ where: { tenantId } });
      await prisma.cuentaContable.deleteMany({ where: { tenantId } });
      await prisma.tenantLicense.deleteMany({ where: { tenantId } });
      await prisma.ubicacion.deleteMany({ where: { tenantId } });
      await prisma.producto.deleteMany({ where: { tenantId } });
      await prisma.categoria.deleteMany({ where: { tenantId } });
      await prisma.almacen.deleteMany({ where: { tenantId } });
      await prisma.reconciliacionGasto.deleteMany({ where: { tenantId } });
      await prisma.cuentaBancaria.deleteMany({ where: { tenantId } });
      await prisma.tipoPago.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { tenantId } });
      await prisma.user.deleteMany({ where: { userId: { in: [userId, ledgerFailUserId] } } });
      if (previousFormalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
      else process.env.CONTABILIDAD_FORMAL_MODE = previousFormalMode;
      auth.user = null;
    }, 120_000);

    /**
     * @description Crea una orden de produccion lista para completarse.
     * @returns {Promise<string>} Identificador de la orden creada.
     */
    async function crearOrdenEnProceso(): Promise<string> {
      ordenCounter += 1;
      const ordenId = `formal-orden-${suffix}-${ordenCounter}`;
      await prisma.ordenProduccion.create({
        data: {
          ordenProduccionId: ordenId,
          tenantId,
          recetaId,
          cantidad: 1,
          estado: 'EN_PROCESO',
          updatedAt: new Date(),
        },
      });
      return ordenId;
    }

    async function pendiente(cantidad: number, rendimiento: number, desperdicio = 0) {
      await prisma.receta.update({ where: { recetaId }, data: { rendimiento } });
      await prisma.recetaIngrediente.updateMany({ where: { recetaId }, data: { desperdicio } });
      const id = await crearOrdenEnProceso();
      await prisma.ordenProduccion.update({
        where: { ordenProduccionId: id }, data: { estado: 'PENDIENTE', cantidad },
      });
      return id;
    }

    const peticion = (body: object = {}) =>
      new NextRequest('http://localhost/api/produccion', { method: 'POST', body: JSON.stringify(body) });
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const saldo = async (productoId: string) =>
      (await prisma.stockUbicacion.findFirst({ where: { tenantId, productoId } }))?.cantidad ?? 0;

    async function enCarrera(id: string, iniciar: () => Promise<unknown>[]) {
      let tomada!: () => void;
      let soltar!: () => void;
      const lista = new Promise<void>(res => { tomada = res; });
      const libre = new Promise<void>(res => { soltar = res; });
      const bloqueo = prisma.$transaction(async tx => {
        await tx.$queryRaw`
          SELECT "ordenProduccionId" FROM "OrdenProduccion"
          WHERE "ordenProduccionId" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE
        `;
        tomada();
        await libre;
      }, { timeout: 10_000 });
      await Promise.race([lista, bloqueo]);
      const resultados = Promise.all(iniciar());
      try {
        await vi.waitFor(async () => {
          const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND (query LIKE '%"OrdenProduccion"%' OR query LIKE '%"StockUbicacion"%' OR query LIKE '%"Producto"%')
              AND pid <> pg_backend_pid()
          `;
          expect(Number(r.n)).toBe(2);
        }, { timeout: 3_000, interval: 20 });
      } finally {
        soltar();
        await bloqueo;
        await resultados;
      }
      return resultados;
    }

    it.each([true, false])('#12: sin consumo verificable no repone material ni cancela (HTTP: %s)', async (http) => {
      auth.user = userFor(userId);
      const id = await crearOrdenEnProceso();
      const antes = await saldo(ingredientProductoId);
      const legadoAntes = (await prisma.producto.findUniqueOrThrow({ where: { id: ingredientProductoId } })).stock;

      if (http) {
        const response = await cancelarHttp(peticion(), params(id));
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: 'CONSUMO_PRODUCCION_NO_VERIFICABLE' });
      } else {
        const response = await cancelarOrdenProduccionAction(id);
        expect(response).toMatchObject({ success: false, error: { code: 'CONSUMO_PRODUCCION_NO_VERIFICABLE' } });
      }

      const orden = await prisma.ordenProduccion.findUniqueOrThrow({ where: { ordenProduccionId: id } });
      expect(orden.estado).toBe('EN_PROCESO');
      expect(await saldo(ingredientProductoId)).toBe(antes);
      expect((await prisma.producto.findUniqueOrThrow({ where: { id: ingredientProductoId } })).stock).toBe(legadoAntes);
      expect(await prisma.stockMoveLine.count({ where: { tenantId, tipoOrigen: 'PRODUCCION', origenId: id } })).toBe(0);
    });

    it.each([true, false])('#12: repone solo lo consumido y no escribe stock legado (HTTP: %s)', async (http) => {
      auth.user = userFor(userId);
      const id = await pendiente(1, 3);
      const antes = await saldo(ingredientProductoId);
      const legadoAntes = (await prisma.producto.findUniqueOrThrow({ where: { id: ingredientProductoId } })).stock;
      expect((await aprobarHttp(peticion(), params(id))).status).toBe(200);
      expect(await saldo(ingredientProductoId)).toBe(antes - 2);
      if (http) expect((await cancelarHttp(peticion(), params(id))).status).toBe(200);
      else expect(await cancelarOrdenProduccionAction(id)).toMatchObject({ success: true });
      expect(await saldo(ingredientProductoId)).toBe(antes);
      expect((await prisma.producto.findUniqueOrThrow({ where: { id: ingredientProductoId } })).stock).toBe(legadoAntes);
      expect(await prisma.stockMoveLine.findMany({
        where: { tenantId, tipoOrigen: 'PRODUCCION', origenId: id },
        select: { secuencia: true, cantidad: true }, orderBy: { secuencia: 'asc' },
      })).toEqual([{ secuencia: 'ING-0', cantidad: -2 }, { secuencia: 'REV-ING-0', cantidad: 2 }]);
    });

    it.each([true, false])('#19: dos cierres concurrentes, segundo HTTP: %s', async (segundoHttp) => {
      auth.user = userFor(userId);
      const id = await pendiente(2, 3);
      expect((await aprobarHttp(peticion(), params(id))).status).toBe(200);
      const antes = await saldo(productoFinalId);
      await enCarrera(id, () => [
        completarHttp(peticion(), params(id)),
        segundoHttp ? completarHttp(peticion(), params(id)) : completarOrdenProduccionAction(id),
      ]);
      expect((await completarHttp(peticion(), params(id))).status).toBe(400);
      expect(await saldo(productoFinalId)).toBe(antes + 6);
      expect(await prisma.ordenProduccionHistorial.count({
        where: { ordenProduccionId: id, estadoNuevo: 'COMPLETADA' },
      })).toBe(1);
    });

    it.each([true, false])('#20: exclusión de cierre y cancelación (HTTP cierra: %s)', async (httpCierra) => {
      auth.user = userFor(userId);
      const id = await pendiente(3, 2);
      const insumo = await saldo(ingredientProductoId);
      const final = await saldo(productoFinalId);
      expect((await aprobarHttp(peticion(), params(id))).status).toBe(200);
      await enCarrera(id, () => httpCierra
        ? [completarHttp(peticion(), params(id)), cancelarOrdenProduccionAction(id)]
        : [cancelarHttp(peticion(), params(id)), completarOrdenProduccionAction(id)]);
      const orden = await prisma.ordenProduccion.findUniqueOrThrow({ where: { ordenProduccionId: id } });
      expect(['COMPLETADA', 'CANCELADA']).toContain(orden.estado);
      const cerrada = orden.estado === 'COMPLETADA';
      expect([await saldo(ingredientProductoId), await saldo(productoFinalId)])
        .toEqual(cerrada ? [insumo - 6, final + 6] : [insumo, final]);
      expect(await prisma.ordenProduccionHistorial.count({
        where: { ordenProduccionId: id, estadoNuevo: { in: ['COMPLETADA', 'CANCELADA'] } },
      })).toBe(1);
    });

    it('#21: congela las unidades definidas en la aprobación', async () => {
      auth.user = userFor(userId);
      const id = await pendiente(2, 3);
      expect((await aprobarHttp(peticion(), params(id))).status).toBe(200);
      const antes = await saldo(productoFinalId);
      await prisma.receta.update({ where: { recetaId }, data: { rendimiento: 4 } });
      expect((await completarOrdenProduccionAction(id)).success).toBe(true);
      expect(await saldo(productoFinalId)).toBe(antes + 6);
    });

    it('#22: las tres unidades realmente consumidas se valoran a 30', async () => {
      auth.user = userFor(userId);
      const id = await pendiente(1, 1, 0.25);
      await prisma.producto.update({ where: { id: ingredientProductoId }, data: { precioCosto: 10 } });
      const antes = await saldo(ingredientProductoId);
      try {
        expect((await aprobarHttp(peticion(), params(id))).status).toBe(200);
        expect(await saldo(ingredientProductoId)).toBe(antes - 3);
        const cierre = await completarHttp(peticion(), params(id));
        expect(cierre.status).toBe(200);
        expect((await cierre.json()).costoMateriales).toBe(30);
      } finally {
        await prisma.producto.update({ where: { id: ingredientProductoId }, data: { precioCosto: 100 } });
        await prisma.recetaIngrediente.updateMany({ where: { recetaId }, data: { desperdicio: 0 } });
      }
    });

    it('#23: un fallo de conciliación solicitada revierte el cierre y permite repetirlo', async () => {
      auth.user = userFor(userId);
      const id = await pendiente(1, 1);
      expect((await aprobarOrdenProduccionAction(id)).success).toBe(true);
      const antes = await readSnapshot();
      const saldoLegado = async () => (await prisma.producto.findUniqueOrThrow({ where: { id: productoFinalId } })).stock;
      const stockAntes = await saldoLegado();
      const cuenta = await prisma.cuentaBancaria.create({
        data: { tenantId, nombreBanco: 'Prueba', numeroCuenta: id, tipoCuenta: 'CORRIENTE' },
      });
      const tipo = await prisma.tipoPago.create({ data: { tenantId, nombre: 'Efectivo' } });
      const pago = { cuentaId: cuenta.cuentaId, tipoPagoId: tipo.tipoId };
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "ReconciliacionGasto" ADD CONSTRAINT "r06_test_failure" CHECK ("referenciaId" <> '${id}')`,
      );
      try {
        expect((await completarHttp(peticion(pago), params(id))).status).toBe(500);
        expect(await readSnapshot()).toEqual(antes);
        expect(await saldoLegado()).toBe(stockAntes);
      } finally {
        await prisma.$executeRaw`ALTER TABLE "ReconciliacionGasto" DROP CONSTRAINT "r06_test_failure"`;
      }
      expect((await completarHttp(peticion(pago), params(id))).status).toBe(200);
      expect(await prisma.reconciliacionGasto.count({ where: { tenantId, referenciaId: id } })).toBe(1);
    });

    it('contabiliza la salida de produccion y termina la orden', async () => {
      const ordenId = await crearOrdenEnProceso();
      const before = await readSnapshot();

      auth.user = userFor(userId);
      const resultado = await completarOrdenProduccionAction(ordenId);

      expect(resultado.success).toBe(true);
      const after = await readSnapshot();
      const orden = after.ordenes.find((row) => row.id === ordenId);
	      expect(orden?.estado).toBe('COMPLETADA');
	      expect(orden?.costoMateriales).toBe(200);
      expect(after.historial).toBe(before.historial + 1);
      expect(after.ledger).toHaveLength(before.ledger.length + 1);

      const asiento = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'orden_produccion',
            origenId: ordenId,
          },
        },
        include: { lineas: { orderBy: { orden: 'asc' } } },
      });
      expect(asiento.estado).toBe('CONTABILIZADO');
      expect(orden?.fechaContabilizacion).toBe(asiento.fecha.toISOString());
      const candidatoProduccion = (await recolectarCandidatos(tenantId)).find(
        (candidato) => candidato.origenTipo === 'orden_produccion' && candidato.origenId === ordenId,
      );
      expect(candidatoProduccion).toMatchObject({
        fecha: asiento.fecha,
        evento: { tipo: 'PRODUCCION_SALIDA', monto: 200, moneda: 'CUP' },
      });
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
      expect(debe.toString()).toBe('200');
      expect(haber.toString()).toBe('200');
    });

    it('revierte la salida de produccion cuando falla el insert del asiento', async () => {
      const ordenId = await crearOrdenEnProceso();
      const before = await readSnapshot();

      auth.user = userFor(ledgerFailUserId);
      const resultado = await completarOrdenProduccionAction(ordenId);

      expect(resultado.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
    });
  },
);
