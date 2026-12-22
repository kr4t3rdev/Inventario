/**
 * @description Test de integración real del rollback físico formal de la merma
 * de inventario (R6.1, familia de inventario).
 *
 * La merma escribe la merma, descuenta el stock de la ubicación, registra el
 * kardex y crea su documento espejo `AjusteInventario`; todo eso comparte
 * transacción con el asiento formal `MERMA_INVENTARIO`. El test comprueba, en
 * modo `enforce`, que el fallo del insert del asiento revierte el conjunto
 * completo: no queda merma, ni ajuste, ni kardex, ni stock descontado.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { emitirReversionMermaSiContabilizada } from '@/features/contabilidad-formal/services/inventory-adjustment-posting-service';
import { recolectarCandidatos } from '@/features/contabilidad-formal/services/replay-source-collector';
import {
  seedPlanContable,
  seedPlantillasGlobales,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const dbUrl = assertDisposableDatabase(process.env);

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({
  getCurrentUser: async () => auth.user,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: async () => ({ user: auth.user }) }));
const { DELETE: cancelarMobile, GET: detalleLegacy } = await import('@/app/api/mobile/mermas/[id]/route');
const { POST: crearMobile, GET: listaLegacy } = await import('@/app/api/mobile/mermas/route');
const { GET: listaV1 } = await import('@/app/api/mobile/v1/mermas/route');
const { GET: detalleV1 } = await import('@/app/api/mobile/v1/mermas/[id]/route');

const { createMermaAction, deleteMermaAction, updateMermaAction, getMermasAction, getMermaByIdAction, getMermaStatsAction } = await import('@/features/mermas/actions');

const suffix = randomUUID().replaceAll('-', '');
const tenantId = `formal_merma_${suffix}`;
const userId = `formal_user_${suffix}`;
const ledgerFailUserId = `formal_ledger_fail_${suffix}`;
const ledgerFailureFunction = `formal_merma_ledger_failure_${suffix}`;
const ledgerFailureTrigger = `formal_merma_ledger_trigger_${suffix}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;

let productoId = '';
let almacenId = '';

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
    planFeatures: { inventario: true },
  } as unknown as AuthenticatedUser;
}

/**
 * @description Registra la merma dentro del contexto del tenant.
 * @param {Record<string, unknown>} input - Payload de la merma.
 * @param {string} actorId - Actor que ejecuta la operación.
 * @returns {Promise<{ success: boolean; error?: { message?: string } }>} Respuesta de la action.
 */
async function registrarMerma(input: Record<string, unknown>, actorId = userId) {
  auth.user = userFor(actorId);
  return createMermaAction(input as never);
}

/**
 * @description Captura el estado operativo y el libro mayor para comparar
 * antes/después del failpoint.
 * @returns {Promise<object>} Fotografía del estado persistido del tenant.
 */
async function readSnapshot() {
  const [mermas, ajustes, kardex, stock, notificaciones, asientos, lineas] = await Promise.all([
    prisma.merma.count({ where: { tenantId } }),
    prisma.ajusteInventario.count({ where: { tenantId } }),
    prisma.stockMoveLine.count({ where: { tenantId } }),
    prisma.stockUbicacion.findMany({
      where: { tenantId },
      select: { productoId: true, cantidad: true, cantidadDisponible: true },
      orderBy: { productoId: 'asc' },
    }),
    prisma.notification.count({ where: { type: 'merma' } }),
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
    mermas,
    ajustes,
    kardex,
    notificaciones,
    lineas,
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
  'rollback fisico formal de la merma de inventario en PostgreSQL aislado',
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
          nombre: `formal-merma-${suffix}`,
          slug: `formal-merma-${suffix}`,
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
      await prisma.moneda.upsert({ where: { codigo: 'USD' },
        create: { codigo: 'USD', nombre: 'Dólar estadounidense', simbolo: '$' }, update: {} });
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
      const producto = await prisma.producto.create({
        data: {
          nombre: `Prod ${suffix}`,
          precioCosto: 100,
          precioVenta: 500,
          stock: 10,
          tenant: { connect: { tenantId } },
          categoria: { connect: { catId: categoria.catId } },
          almacen: { connect: { almacenId: almacen.almacenId } },
        },
      });
      productoId = producto.id;
      await prisma.stockUbicacion.create({
        data: {
          tenantId,
          productoId,
          tipoUbicacion: 'almacen',
          ubicacionId: almacenId,
          cantidad: 10,
          cantidadDisponible: 10,
        },
      });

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
      auth.user = null;
    });

    it('contabiliza la merma con su asiento formal y su documento espejo', async () => {
      const before = await readSnapshot();
      const resultado = await registrarMerma({
        productoId,
        cantidad: 2,
        motivo: 'Merma de control',
        almacenId,
      });

      expect(resultado.success).toBe(true);
      const after = await readSnapshot();
      expect(after.mermas).toBe(before.mermas + 1);
      expect(after.ajustes).toBe(before.ajustes + 1);
      expect(after.kardex).toBe(before.kardex + 1);
      expect(after.stock[0].cantidad).toBe(8);
      expect(after.stock[0].disponible).toBe(8);
      expect(after.ledger).toHaveLength(before.ledger.length + 1);

      const ajuste = await prisma.ajusteInventario.findFirstOrThrow({
        where: { tenantId },
        select: { id: true },
      });
      const asiento = await prisma.asiento.findUniqueOrThrow({
        where: {
          tenantId_origenTipo_origenId: {
            tenantId,
            origenTipo: 'ajuste_merma',
            origenId: ajuste.id,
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
      expect(debe.toString()).toBe('200');
      expect(haber.toString()).toBe('200');
    });

    it('revierte la escritura operativa y el libro mayor cuando falla el insert del asiento', async () => {
      const before = await readSnapshot();
      const resultado = await registrarMerma(
        {
          productoId,
          cantidad: 3,
          motivo: 'Merma con failpoint de ledger',
          almacenId,
        },
        ledgerFailUserId,
      );

      expect(resultado.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
    });

    it('elimina la merma con su asiento inverso y devuelve el stock', async () => {
      const creada = await registrarMerma({
        productoId,
        cantidad: 1,
        motivo: 'Merma que se anula',
        almacenId,
      });
      expect(creada.success).toBe(true);
      const mermaId = (creada as { data?: { mermaId?: string } }).data?.mermaId;
      expect(typeof mermaId).toBe('string');

      const before = await readSnapshot();
      auth.user = userFor(userId);
      const eliminada = await deleteMermaAction(mermaId as string);

      expect(eliminada.success).toBe(true);
      const after = await readSnapshot();
      expect(after.mermas).toBe(before.mermas - 1);
      // La eliminacion devuelve al stock la cantidad de la merma anulada.
      expect(after.stock[0].cantidad).toBe(before.stock[0].cantidad + 1);
      expect(after.stock[0].disponible).toBe(before.stock[0].disponible + 1);
      // El asiento inverso compensa el reconocimiento de la merma.
      expect(after.ledger).toHaveLength(before.ledger.length + 1);
      const inverso = after.ledger.at(-1);
      expect(inverso?.origenTipo).toBe('ajuste_merma_reversado');
      const ajuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: mermaId } });
      const asiento = await prisma.asiento.findFirstOrThrow({ where: {
        tenantId, origenTipo: 'ajuste_merma_reversado', origenId: ajuste.id,
      } });
      expect(ajuste.mermaReversionFecha).toEqual(asiento.fecha);
      expect(ajuste.mermaReversionRegistradaAt).toEqual(asiento.fecha);
      const candidato = (await recolectarCandidatos(tenantId))
        .find((item) => item.origenTipo === 'ajuste_merma_reversado' && item.origenId === ajuste.id);
      expect(candidato).toMatchObject({ fecha: asiento.fecha,
        evento: { tipo: 'MERMA_INVENTARIO_REVERSADA', montoFuncional: Math.abs(Number(ajuste.costoTotal)) } });
      expect(candidato?.causaOmision).toBeUndefined();
    });

    it('revierte la eliminacion de la merma cuando falla el insert del asiento inverso', async () => {
      const creada = await registrarMerma({
        productoId,
        cantidad: 1,
        motivo: 'Merma anulada con failpoint',
        almacenId,
      });
      expect(creada.success).toBe(true);
      const mermaId = (creada as { data?: { mermaId?: string } }).data?.mermaId;

      const before = await readSnapshot();
      auth.user = userFor(ledgerFailUserId);
      const eliminada = await deleteMermaAction(mermaId as string);

      expect(eliminada.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
      const ajuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: mermaId } });
      expect(ajuste.mermaReversionFecha).toBeNull();
      expect(ajuste.mermaReversionRegistradaAt).toBeNull();
    });

    it('no duplica stock ni asiento al eliminar la misma merma concurrentemente', async () => {
      const creada = await registrarMerma({ productoId, cantidad: 1, motivo: 'Carrera local', almacenId });
      expect(creada.success).toBe(true);
      const mermaId = (creada as { data?: { mermaId?: string } }).data?.mermaId as string;
      const ajuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: mermaId } });
      const before = await readSnapshot();
      auth.user = userFor(userId);
      const resultados = await Promise.all([deleteMermaAction(mermaId), deleteMermaAction(mermaId)]);
      expect(resultados.filter((resultado) => resultado.success)).toHaveLength(1);
      const after = await readSnapshot();
      expect(after.stock[0].cantidad).toBe(before.stock[0].cantidad + 1);
      expect(after.stock[0].disponible).toBe(before.stock[0].disponible + 1);
      expect(await prisma.asiento.count({ where: {
        tenantId, origenTipo: 'ajuste_merma_reversado', origenId: ajuste.id,
      } })).toBe(1);
    });

    it('revierte la fecha provisional si ya existía un asiento inverso', async () => {
      const creada = await registrarMerma({ productoId, cantidad: 1, motivo: 'Reverso previo', almacenId });
      expect(creada.success).toBe(true);
      const mermaId = (creada as { data?: { mermaId?: string } }).data?.mermaId as string;
      const ajuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: mermaId } });
      await prisma.$transaction((tx) => emitirReversionMermaSiContabilizada(tx, { tenantId, userId }, {
        ajusteInventarioId: ajuste.id, fecha: new Date(), costoTotal: Number(ajuste.costoTotal),
        fechaValoracionOriginal: ajuste.createdAt,
      }));
      const before = await readSnapshot();
      auth.user = userFor(userId);
      const resultado = await deleteMermaAction(mermaId);
      expect(resultado.success).toBe(false);
      expect(await readSnapshot()).toEqual(before);
      const despues = await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: ajuste.id } });
      expect(despues.mermaReversionFecha).toBeNull();
      expect(despues.mermaReversionRegistradaAt).toBeNull();
    });

    it('conserva evidencia FX de la reversión con moneda funcional USD', async () => {
      const tasa = await prisma.tasaCambio.create({ data: { monedaOrigenId: 'CUP', monedaDestino: 'USD',
        tasa: 0.04, fechaVigencia: new Date(Date.now() - 60_000) } });
      try {
        await prisma.tenantAccountingPolicy.update({ where: { tenantId }, data: { functionalCurrencyCode: 'USD' } });
        const creada = await registrarMerma({ productoId, cantidad: 1, motivo: 'Merma FX local', almacenId });
        expect(creada.success).toBe(true);
        const mermaId = (creada as { data?: { mermaId?: string } }).data?.mermaId as string;
        const ajuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: mermaId } });
        auth.user = userFor(userId);
        expect((await deleteMermaAction(mermaId)).success).toBe(true);
        const evidencia = await prisma.fxEvidence.findFirstOrThrow({ where: {
          tenantId, sourceType: 'ajuste_merma_reversado', sourceId: ajuste.id,
        } });
        const asiento = await prisma.asiento.findFirstOrThrow({ where: {
          tenantId, origenTipo: 'ajuste_merma_reversado', origenId: ajuste.id,
        }, include: { lineas: true } });
        expect(evidencia.functionalCurrency).toBe('USD');
        expect(evidencia.fxCatalogRateId).toBe(tasa.tasaId);
        expect(evidencia.cutoffAt).toEqual(ajuste.createdAt);
        expect(asiento.lineas.every((linea) => linea.fxEvidenceFingerprint === evidencia.evidenceFingerprint)).toBe(true);
        const candidato = (await recolectarCandidatos(tenantId))
          .find((item) => item.origenTipo === 'ajuste_merma_reversado' && item.origenId === ajuste.id);
        expect(candidato?.causaOmision).toBeUndefined();
        expect(candidato?.evento).toMatchObject({ montoFuncional: 100 * 0.04,
          monedaFuncional: 'USD', fxEvidenceFingerprint: evidencia.evidenceFingerprint });

        const otra = await registrarMerma({ productoId, cantidad: 1, motivo: 'Rollback FX local', almacenId });
        expect(otra.success).toBe(true);
        const otraId = (otra as { data?: { mermaId?: string } }).data?.mermaId as string;
        const otroAjuste = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: otraId } });
        auth.user = userFor(ledgerFailUserId);
        expect((await deleteMermaAction(otraId)).success).toBe(false);
        expect(await prisma.fxEvidence.count({ where: { tenantId,
          sourceType: 'ajuste_merma_reversado', sourceId: otroAjuste.id } })).toBe(0);
        const trasFallo = await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: otroAjuste.id } });
        expect(trasFallo.mermaReversionFecha).toBeNull();
      } finally {
        await prisma.tenantAccountingPolicy.update({ where: { tenantId }, data: { functionalCurrencyCode: 'CUP' } });
        await prisma.tasaCambio.delete({ where: { tasaId: tasa.tasaId } });
      }
    });
    async function productoReserva() {
      const base = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
      const p = await prisma.producto.create({ data: { tenantId, nombre: randomUUID(), categoriaId: base.categoriaId,
        almacenId, stock: 20, precioCosto: 100, precioVenta: 150 } });
      await prisma.stockUbicacion.create({ data: { tenantId, productoId: p.id, tipoUbicacion: 'almacen',
        ubicacionId: almacenId, cantidad: 20, cantidadReservada: 5, cantidadDisponible: 15 } });
      const creada = await registrarMerma({ productoId: p.id, cantidad: 2, motivo: 'Merma con reserva', almacenId });
      expect(creada.success).toBe(true);
      const id = (creada as { data?: { mermaId?: string } }).data?.mermaId as string;
      return { id, productoId: p.id };
    }

    it('el espejo de alta con reservas refleja físico antes/después y no disponible', async () => {
      const f = await productoReserva();
      const espejo = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: f.id, estado: 'APLICADO' } });
      expect(espejo).toMatchObject({ cantidadTeorica: 20, cantidadContada: 18, diferencia: -2 });
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId, ubicacionId: almacenId } }))
        .toMatchObject({ cantidad: 18, cantidadReservada: 5, cantidadDisponible: 13 });
    });

    it('dos ediciones sucesivas conservan la última salida Kardex y el espejo físico', async () => {
      const f = await productoReserva();
      for (const cantidad of [3, 4]) expect((await updateMermaAction({ mermaId: f.id, cantidad })).success).toBe(true);
      const movimientos = await prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'MERMA', origenId: f.id } });
      expect(movimientos.reduce((sum, m) => sum + m.cantidad, 0)).toBe(-4);
      expect(movimientos).toHaveLength(5);
      const espejo = await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, origenMermaId: f.id, estado: 'APLICADO' } });
      expect(espejo).toMatchObject({ cantidadTeorica: 20, cantidadContada: 16, diferencia: -4 });
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId, ubicacionId: almacenId } }))
        .toMatchObject({ cantidad: 16, cantidadReservada: 5, cantidadDisponible: 11 });
      expect((await deleteMermaAction(f.id)).success).toBe(true);
      const final = await prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'MERMA', origenId: f.id } });
      expect(final.reduce((sum, m) => sum+m.cantidad,0)).toBe(0);
    });

    async function productoParaCarrera() {
      const base = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
      const p = await prisma.producto.create({ data: { tenantId, nombre: randomUUID(), categoriaId: base.categoriaId,
        almacenId, stock: 18, precioCosto: 100, precioVenta: 150 } });
      await prisma.stockUbicacion.create({ data: { tenantId, productoId: p.id, tipoUbicacion: 'almacen',
        ubicacionId: almacenId, cantidad: 18, cantidadReservada: 5, cantidadDisponible: 13 } });
      const m = await prisma.merma.create({ data: { tenantId, productoId: p.id, almacenId, cantidad: 2, costoTotal: 200 } });
      return { id: m.mermaId, productoId: p.id };
    }

    async function carrera<A, B>(id: string, a: () => Promise<A>, b: () => Promise<B>) {
      const c = new Client({ connectionString: dbUrl });
      await c.connect();
      await c.query('BEGIN');
      await c.query('SELECT "mermaId" FROM "Merma" WHERE "mermaId" = $1 FOR UPDATE', [id]);
      const bloqueadas = async (n: number) => {
        for (let i = 0; i < 150; i++) {
          await c.query('SELECT pg_stat_clear_snapshot()');
          const { rows } = await c.query(`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
            AND query LIKE '%"Merma"%'`);
          if (rows[0].n >= n) return;
          await wait(20);
        }
        throw new Error('No se observaron ambas operaciones sobre Merma');
      };
      try {
        const primera = a(); await bloqueadas(1);
        const segunda = b(); await bloqueadas(2);
        await c.query('ROLLBACK');
        return await Promise.all([primera, segunda] as const);
      } finally { await c.query('ROLLBACK'); await c.end(); }
    }

    it.each(['edición','anulación-web','anulación-móvil'] as const)('edición gana la carrera contra %s sin reaplicar snapshot obsoleto', async rival => {
      const f = await productoParaCarrera();
      auth.user = userFor(userId);
      const segunda = async () => rival === 'edición' ? (await updateMermaAction({ mermaId: f.id, cantidad: 4 })).success
        : rival === 'anulación-web' ? (await deleteMermaAction(f.id)).success
        : (await cancelarMobile(new Request('http://localhost/api/mobile/mermas/' + f.id, { method: 'DELETE' }),
          { params: Promise.resolve({ id: f.id }) })).status === 200;
      const [primera, ultima] = await carrera(f.id, () => updateMermaAction({ mermaId: f.id, cantidad: 3 }), segunda);
      expect(primera.success).toBe(true);
      expect(ultima).toBe(false);
      expect(await prisma.merma.findUniqueOrThrow({ where: { mermaId: f.id } })).toMatchObject({ cantidad: 3 });
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId } }))
        .toMatchObject({ cantidad: 17, cantidadReservada: 5, cantidadDisponible: 12 });
      expect(await prisma.ajusteInventario.count({ where: { tenantId, origenMermaId: f.id, estado: 'APLICADO' } })).toBe(1);
      expect((await prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'MERMA', origenId: f.id } }))
        .reduce((s,m) => s+m.cantidad,0)).toBe(-3);
    });

    it('anulación ganadora impide edición obsoleta sin reaplicación de stock', async () => {
      const f = await productoParaCarrera();
      auth.user = userFor(userId);
      const [anulada, editada] = await carrera(f.id, () => deleteMermaAction(f.id), () => updateMermaAction({ mermaId: f.id, cantidad: 3 }));
      expect(anulada.success).toBe(true);
      expect(editada).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
      expect(await prisma.merma.findUnique({ where: { mermaId: f.id } })).toBeNull();
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId } }))
        .toMatchObject({ cantidad: 20, cantidadReservada: 5, cantidadDisponible: 15 });
    });

    it.each(['web','mobile'] as const)('merma multíhoja editada y anulada por %s conserva detalle y reserva', async canal => {
      const f = await productoParaCarrera();
      await prisma.merma.delete({ where: { mermaId: f.id } }); // fixture aún sin historia
      const general = await prisma.ubicacion.findFirst({ where: { tenantId, almacenId, nombre: 'General' } }) ??
        await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: 'General', tipo: 'HOJA' } });
      const otra = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: randomUUID(), tipo: 'HOJA' } });
      await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId: f.productoId }, data: { cantidad: 20, cantidadDisponible: 15 } });
      for (const [hoja, cantidad, reserva] of [[general.id, 15, 5], [otra.id, 5, 0]] as const)
        await prisma.stockUbicacionDetalle.create({ data: { tenantId, productoId: f.productoId, almacenId,
          ubicacionHijaId: hoja, cantidad, cantidadReservada: reserva, cantidadDisponible: cantidad-reserva } });
      const detalle = async () => Promise.all([general.id, otra.id].map(ubicacionHijaId =>
        prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId: f.productoId, ubicacionHijaId } })));
      const creada = await registrarMerma({ productoId: f.productoId, cantidad: 14, almacenId });
      expect(creada.success).toBe(true);
      const id = (creada as { data?: { mermaId?: string } }).data?.mermaId as string;
      const movimientos = await prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'MERMA', origenId: id } });
      expect(movimientos).toHaveLength(2);
      expect(movimientos.every(m => m.ubicacionHijaId && /-HOJA-\d+$/.test(m.secuencia))).toBe(true);
      expect((await updateMermaAction({ mermaId: id, cantidad: 12 })).success).toBe(true);
      const anulada = canal === 'web' ? (await deleteMermaAction(id)).success
        : (await cancelarMobile(new Request('http://localhost/api/mobile/mermas/' + id, { method: 'DELETE' }),
          { params: Promise.resolve({ id }) })).status === 200;
      expect(anulada).toBe(true);
      expect(await detalle()).toMatchObject([{ cantidad: 15, cantidadReservada: 5, cantidadDisponible: 10 },
        { cantidad: 5, cantidadReservada: 0, cantidadDisponible: 5 }]);
      const neto = new Map<string, number>();
      for (const m of await prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'MERMA', origenId: id } }))
        neto.set(m.ubicacionHijaId!, (neto.get(m.ubicacionHijaId!) ?? 0) + m.cantidad);
      expect([...neto.values()].every(v => v === 0)).toBe(true);
    });

    it('no repone una merma si una compensación por hoja existente tiene costo distinto', async () => {
      const f = await productoReserva();
      const original = await prisma.stockMoveLine.findFirstOrThrow({ where: { tenantId, tipoOrigen: 'MERMA', origenId: f.id } });
      await prisma.stockMoveLine.create({ data: { tenantId, productoTenantId: tenantId, productoId: f.productoId,
        tipoOrigen: 'MERMA', origenId: f.id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
        ubicacionHijaId: original.ubicacionHijaId, ubicacionHijaKey: original.ubicacionHijaKey,
        secuencia: 'REV-' + original.secuencia, cantidad: -original.cantidad, costoUnitario: 101, costoTotal: -original.cantidad * 101 } });
      expect((await deleteMermaAction(f.id)).success).toBe(false);
      expect(await prisma.merma.findUniqueOrThrow({ where: { mermaId: f.id } })).toMatchObject({ cantidad: 2 });
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId } }))
        .toMatchObject({ cantidad: 18, cantidadReservada: 5, cantidadDisponible: 13 });
    });

    it.each(['alta-web','editar-web','anular-web','alta-móvil','anular-móvil','lista-web','detalle-web','stats-web',
      'lista-legacy','detalle-legacy','lista-v1','detalle-v1'] as const)('deniega %s sin el permiso nombrado', async operacion => {
      const f = await productoReserva();
      auth.user = { ...userFor(userId), permissions: new Set() };
      const req = new Request('http://localhost/api/mobile/mermas/' + f.id);
      const ctx = { params: Promise.resolve({ id: f.id }) };
      const acciones = {
        'alta-web': () => createMermaAction({ productoId: f.productoId, cantidad: 1, almacenId }),
        'editar-web': () => updateMermaAction({ mermaId: f.id, cantidad: 3 }),
        'anular-web': () => deleteMermaAction(f.id),
        'lista-web': () => getMermasAction(), 'detalle-web': () => getMermaByIdAction(f.id),
        'stats-web': () => getMermaStatsAction(),
      };
      const rutas = {
        'alta-móvil': () => crearMobile(new Request('http://localhost/api/mobile/mermas', { method: 'POST',
          body: JSON.stringify({ productoId: f.productoId, cantidad: 1 }) })),
        'anular-móvil': () => cancelarMobile(req, ctx), 'lista-legacy': () => listaLegacy(req),
        'detalle-legacy': () => detalleLegacy(req, ctx), 'lista-v1': () => listaV1(req), 'detalle-v1': () => detalleV1(req, ctx),
      };
      if (operacion in acciones) expect(await acciones[operacion as keyof typeof acciones]()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      else expect((await rutas[operacion as keyof typeof rutas]()).status).toBe(403);
      expect(await prisma.merma.findUniqueOrThrow({ where: { mermaId: f.id } })).toMatchObject({ cantidad: 2 });
      expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId } }))
        .toMatchObject({ cantidad: 18, cantidadReservada: 5 });
    });

    async function mermaAjena() {
      const otro = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
      const a = await prisma.almacen.create({ data: { tenantId: otro.tenantId, nombre: 'Almacén ajeno' } });
      const c = await prisma.categoria.create({ data: { tenantId: otro.tenantId, nombre: 'Categoría ajena' } });
      const p = await prisma.producto.create({ data: { tenantId: otro.tenantId, almacenId: a.almacenId,
        categoriaId: c.catId, nombre: 'Producto ajeno', stock: 10, precioCosto: 100, precioVenta: 150 } });
      const productoAjeno = await prisma.merma.create({ data: { tenantId, productoId: p.id, almacenId, cantidad: 1 } });
      const almacenAjeno = await prisma.merma.create({ data: { tenantId, productoId, almacenId: a.almacenId, cantidad: 1 } });
      return { productoAjeno, almacenAjeno };
    }

    it.each(['web', 'legacy', 'v1'] as const)('lectores %s ocultan relaciones históricas ajenas', async canal => {
      const f = await productoReserva();
      const { productoAjeno, almacenAjeno } = await mermaAjena();
      auth.user = userFor(userId);
      const ids = [productoAjeno.mermaId, almacenAjeno.mermaId];
      if (canal === 'web') {
        const lista = await getMermasAction();
        expect(JSON.stringify(lista)).toContain(f.id);
        for (const id of ids) {
          expect(JSON.stringify(lista)).not.toContain(id);
          expect(await getMermaByIdAction(id)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
        }
      } else {
        const lista = await (canal === 'legacy' ? listaLegacy : listaV1)(new Request('http://localhost/api/mobile/mermas'));
        const json = JSON.stringify(await lista.json());
        expect(json).toContain(f.id);
        for (const id of ids) {
          expect(json).not.toContain(id);
          expect((await (canal === 'legacy' ? detalleLegacy : detalleV1)(new Request('http://localhost/api/mobile/mermas/' + id),
            { params: Promise.resolve({ id }) })).status).toBe(404);
        }
      }
    });

    it.each(['edición', 'anulación-web', 'anulación-móvil'] as const)('no permite %s de una merma histórica con almacén ajeno', async operacion => {
      const { almacenAjeno: f } = await mermaAjena();
      auth.user = userFor(userId);
      if (operacion === 'edición') expect(await updateMermaAction({ mermaId: f.mermaId, motivo: 'Intento' })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
      else if (operacion === 'anulación-web') expect(await deleteMermaAction(f.mermaId)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
      else expect((await cancelarMobile(new Request('http://localhost/api/mobile/mermas/' + f.mermaId), { params: Promise.resolve({ id: f.mermaId }) })).status).toBe(404);
      expect(await prisma.merma.findUniqueOrThrow({ where: { mermaId: f.mermaId } })).toMatchObject({ cantidad: 1, motivo: null });
    });

    it('estadísticas omiten relaciones ajenas y un permiso explícito de registrar no habilita editar/eliminar', async () => {
      const f = await productoReserva();
      auth.user = { ...userFor(userId), permissions: new Set(['inventario.mermas.registrar']) };
      const stats = await getMermaStatsAction();
      expect(stats.success).toBe(true);
      await mermaAjena();
      expect(await getMermaStatsAction()).toEqual(stats);
      expect((await getMermaByIdAction(f.id)).success).toBe(true);
      expect(await updateMermaAction({ mermaId: f.id, cantidad: 3 })).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      expect(await deleteMermaAction(f.id)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    });

  },
);
