import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { cancelarConteoAction, conciliarConteoAction, getConteoLineasAction, iniciarConteoAction, registrarConteoAction } from '@/features/inventario/actions-conteos';
import { anularAjusteAction, createAjusteAction } from '@/features/inventario/actions-ajustes';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';
import { registrarMovimiento } from '@/features/inventario/movimientos';
import { GET, POST } from '@/app/api/mobile/v1/stock-counts/route';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';
import {
  assertDisposableDatabase, assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const control = vi.hoisted(() => ({
  user: null as AuthenticatedUser | null,
  lecturas: [] as Array<{ leida: () => void; continuar: Promise<void> }>,
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => control.user }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: async () => ({ user: control.user }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/prisma', async (importOriginal) => {
  const { prisma: real } = await importOriginal<typeof import('@/lib/prisma')>();
  function conBarrera<T extends Pick<typeof real, 'conteoInventario'>>(client: T): T {
    return new Proxy(client, {
      get(target, key) {
        if (key !== 'conteoInventario') return Reflect.get(target, key, target);
        const model = target.conteoInventario;
        return new Proxy(model, {
          get(delegate, method) {
            if (method !== 'findFirst') return Reflect.get(delegate, method, delegate);
            return async (args: Parameters<typeof delegate.findFirst>[0]) => {
              const gate = control.lecturas.shift();
              const result = await delegate.findFirst(args);
              gate?.leida();
              await gate?.continuar;
              return result;
            };
          },
        });
      },
    });
  }
  return {
    prisma: new Proxy(conBarrera(real), {
      get(target, key) {
        if (key !== '$transaction') return Reflect.get(target, key, target);
        return (callback: (tx: Prisma.TransactionClient) => unknown, options?: { isolationLevel?: 'Serializable' }) =>
          real.$transaction(tx => Promise.resolve(callback(conBarrera(tx))), options);
      },
    }),
  };
});
const dbUrl = assertDisposableDatabase(process.env);

function detenerTrasLectura() {
  let leida!: () => void;
  let liberar!: () => void;
  const lectura = new Promise<void>((resolve) => { leida = resolve; });
  const continuar = new Promise<void>((resolve) => { liberar = resolve; });
  control.lecturas.push({ leida, continuar });
  return { lectura, liberar };
}

describe('Conciliación de conteos concurrentes — PostgreSQL', () => {
  const nombre = `r03-count-${randomUUID()}`;
  let tenantId = '';
  let userId = '';
  let categoriaId: string;
  let almacenId: string;

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName",
      inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
    ({ userId } = await prisma.user.create({ data: {
      name: nombre, email: `${nombre}@test.local`, password: 'fixture',
    } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
    control.user = {
      userId, tenantId, name: nombre, email: `${nombre}@test.local`, role: 'regularUser',
      tenantRole: 'manager', isActive: true, planFeatures: { 'conteo-fisico': true, 'ubicaciones-avanzadas': true, 'ajustes-inventario': true },
    };
  });

  afterAll(async () => {
    if (tenantId) {
      const where = { tenantId };
      // Esta limpieza solo opera sobre el tenant sintético de la base desechable verificada.
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`ALTER TABLE "StockMoveLine" DISABLE TRIGGER "stock_move_line_no_delete"`;
        await tx.stockMoveLine.deleteMany({ where });
        await tx.$executeRaw`ALTER TABLE "StockMoveLine" ENABLE TRIGGER "stock_move_line_no_delete"`;
      });
      await prisma.conteoMovilRecibo.deleteMany({ where });
      await prisma.conteoInventario.deleteMany({ where });
      await prisma.ajusteInventario.deleteMany({ where });
      await prisma.producto.deleteMany({ where });
      await prisma.ubicacion.deleteMany({ where });
      await prisma.categoria.deleteMany({ where });
      await prisma.almacen.deleteMany({ where });
      await prisma.tenant.delete({ where });
    }
    if (userId) await prisma.user.deleteMany({ where: { userId } });
    await prisma.$disconnect();
  });

  async function fixture(conteo2 = 12, aislado = false) {
    const ubicacionId = aislado ? (await prisma.almacen.create({ data: { tenantId, nombre: randomUUID() } })).almacenId : almacenId;
    const producto = await prisma.producto.create({ data: {
      tenantId, nombre, categoriaId, almacenId: ubicacionId, stock: 10, precioCosto: 100, precioVenta: 200,
    } });
    const stock = await prisma.stockUbicacion.create({ data: {
      tenantId, productoId: producto.id, tipoUbicacion: 'almacen', ubicacionId,
      cantidad: 10, cantidadDisponible: 10,
    } });
    const conteo = await prisma.conteoInventario.create({ data: {
      tenantId, tipoUbicacion: 'almacen', ubicacionId, estado: 'CONTEO_2',
      lineas: { create: { tenantId, productoId: producto.id, teorico: 10, conteo1: 12, conteo2 } },
    } });
    return { conteoId: conteo.id, stockId: stock.id, productoId: producto.id, ubicacionId };
  }

  async function balance(conteoId: string, stockId: string) {
    const [doc, saldo, ajustes, kardex] = await Promise.all([
      prisma.conteoInventario.findUniqueOrThrow({ where: { id: conteoId } }),
      prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stockId } }),
      prisma.ajusteInventario.count({ where: { tenantId, origenConteoId: conteoId } }),
      prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'CONTEO', origenId: conteoId } }),
    ]);
    return { estado: doc.estado, saldo: saldo.cantidad, ajustes, kardex: kardex.map(x => x.cantidad) };
  }

  it('descarga pasadas ciegas y recupera su recibo sin registrar otra pasada', async () => {
    const { conteoId, productoId, stockId } = await fixture(0, true);
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { estado: 'BORRADOR' } });
    await prisma.conteoLinea.updateMany({ where: { conteoId, tenantId }, data: { conteo1: null, conteo2: null } });
    const original = control.user!;
    const url = new URL('https://example.test/api/mobile/v1/stock-counts');
    url.searchParams.set('conteoId', conteoId);
    const descargar = () => GET(new NextRequest(url));
    const enviar = (pasada: number, cantidad: number, clave: string) => POST(new NextRequest(url, {
      method: 'POST',
      headers: { 'Idempotency-Key': clave },
      body: JSON.stringify({ conteoId, pasada, lineas: [{ productoId, cantidad }] }),
    }));
    try {
      const primera = await descargar();
      expect(primera.status).toBe(200);
      const hoja = await primera.json();
      expect(hoja.conteo.pasada).toBe(1);
      expect(Object.keys(hoja.productos[0]).sort()).toEqual(['codigoInterno', 'codigoNegocio', 'id', 'nombre']);

      const clave = randomUUID();
      const respuestas = await Promise.all([enviar(1, 0, clave), enviar(1, 0, clave)]);
      expect(respuestas.map(({ status }) => status)).toEqual([200, 200]);
      expect(await respuestas[1].json()).toEqual({ id: clave, conteoId, pasada: 1 });
      expect((await enviar(1, 1, clave)).status).toBe(409);
      expect((await descargar()).status).toBe(422);
      const mismo = await enviar(2, 0, randomUUID());
      expect(await mismo.json()).toMatchObject({ code: 'MISMO_CONTADOR' });

      control.user = { ...original, userId: 'segundo-contador', tenantRole: 'economico' };
      expect((await (await descargar()).json()).conteo.pasada).toBe(2);
      const desactualizada = await enviar(1, 0, randomUUID());
      expect(await desactualizada.json()).toMatchObject({ code: 'ESTADO_INVALIDO' });
      expect((await enviar(2, 0, randomUUID())).status).toBe(200);
      expect(await balance(conteoId, stockId)).toEqual({
        estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [],
      });
      expect(await prisma.conteoMovilRecibo.count({ where: { tenantId, conteoId } })).toBe(2);
    } finally {
      control.user = original;
    }
  });

  it('dos claves distintas para la misma pasada generan una sola captura y recibo', async () => {
    const { conteoId, productoId, stockId } = await fixture(0, true);
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { estado: 'BORRADOR' } });
    await prisma.conteoLinea.updateMany({ where: { conteoId, tenantId }, data: { conteo1: null, conteo2: null } });
    const keys = [randomUUID(), randomUUID()];
    const url = 'https://example.test/api/mobile/v1/stock-counts';
    const send = (key: string) => POST(new NextRequest(url, {
      method: 'POST', headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ conteoId, pasada: 1, lineas: [{ productoId, cantidad: 0 }] }),
    }));
    const results = await Promise.all(keys.map(send));
    expect(results.filter(result => result.status === 200)).toHaveLength(1);
    const winner = results.findIndex(result => result.status === 200);
    expect(await (await send(keys[winner])).json()).toMatchObject({ id: keys[winner], conteoId, pasada: 1 });
    expect(await prisma.conteoMovilRecibo.count({ where: { tenantId, conteoId } })).toBe(1);
    expect(await balance(conteoId, stockId)).toMatchObject({ saldo: 10, ajustes: 0, kardex: [] });
    const line = await prisma.conteoLinea.findFirstOrThrow({ where: { tenantId, conteoId, productoId } });
    expect(line.conteo1).toBe(0);
  });

  it('#09: dos conciliaciones que leyeron CONTEO_2 aplican una sola diferencia', async () => {
    const { conteoId, stockId } = await fixture();
    const gateA = detenerTrasLectura();
    const a = conciliarConteoAction({ conteoId, finales: [] });
    await gateA.lectura;
    const gateB = detenerTrasLectura();
    const b = conciliarConteoAction({ conteoId, finales: [] });
    await gateB.lectura;
    gateA.liberar();
    gateB.liberar();
    const resultados = await Promise.all([a, b]);
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'AJUSTADO', saldo: 12, ajustes: 1, kardex: [2] });
    expect(resultados.map(x => x.success).sort()).toEqual([false, true]);
    expect(resultados.find(x => !x.success)?.error.code).toBe('ESTADO_INVALIDO');
  });

  it.each(['conciliación', 'cancelación'])('#10: gana %s y la escritura obsoleta pierde', async (gana) => {
    const { conteoId, stockId } = await fixture();
    const gate = detenerTrasLectura();
    const conciliar = () => conciliarConteoAction({ conteoId, finales: [] });
    const cancelar = () => cancelarConteoAction({ conteoId });
    const [ganador, perdedor] = gana === 'conciliación' ? [conciliar, cancelar] : [cancelar, conciliar];
    const tardio = perdedor();
    await gate.lectura;
    try {
      expect((await ganador()).success).toBe(true);
    } finally {
      gate.liberar();
    }
    const resultado = await tardio;
    expect(await balance(conteoId, stockId)).toEqual(gana === 'conciliación'
      ? { estado: 'AJUSTADO', saldo: 12, ajustes: 1, kardex: [2] }
      : { estado: 'CANCELADO', saldo: 10, ajustes: 0, kardex: [] });
    expect(resultado).toMatchObject({ success: false, error: { code: 'ESTADO_INVALIDO' } });
  });

  it('una captura anterior a la cancelación no puede reabrir el conteo', async () => {
    const { conteoId, stockId, productoId } = await fixture();
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { estado: 'CONTEO_1' } });
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { conteo2: null } });
    const gate = detenerTrasLectura();
    const captura = registrarConteoAction({ conteoId, lineas: [{ productoId, cantidad: 12 }] });
    await gate.lectura;
    try {
      expect((await cancelarConteoAction({ conteoId })).success).toBe(true);
    } finally {
      gate.liberar();
    }
    expect(await captura).toMatchObject({ success: false, error: { code: 'ESTADO_INVALIDO' } });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CANCELADO', saldo: 10, ajustes: 0, kardex: [] });
    expect(await prisma.conteoLinea.findFirstOrThrow({ where: { conteoId } })).toMatchObject({ conteo2: null });
  });

  it.each(['producto inexistente', 'tenant de línea ajeno', 'ubicación ajena'])(
    'rechaza capturar un conteo histórico con %s sin mutar cabecera ni líneas', async caso => {
      const { conteoId, stockId, productoId } = await fixture(12, true);
      const idInvalido = randomUUID();
      await prisma.conteoInventario.update({ where: { id: conteoId }, data: {
        estado: 'BORRADOR', ...(caso === 'ubicación ajena' ? { ubicacionId: idInvalido } : {}),
      } });
      await prisma.conteoLinea.updateMany({ where: { conteoId }, data: {
        conteo1: null, conteo2: null,
        ...(caso === 'producto inexistente' ? { productoId: idInvalido } : {}),
        ...(caso === 'tenant de línea ajeno' ? { tenantId: idInvalido } : {}),
      } });
      const result = await registrarConteoAction({ conteoId, lineas: [
        { productoId: caso === 'producto inexistente' ? idInvalido : productoId, cantidad: 9 },
      ] });
      expect(await balance(conteoId, stockId)).toEqual({ estado: 'BORRADOR', saldo: 10, ajustes: 0, kardex: [] });
      expect(await prisma.conteoLinea.findFirstOrThrow({ where: { conteoId } })).toMatchObject({
        conteo1: null, conteo2: null, usuario1Id: null,
      });
      expect(result).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    },
  );

  it.each(['productoId', 'tenantId'] as const)('no presenta línea histórica con %s inválido como captura válida', async campo => {
    const { conteoId } = await fixture(12, true);
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { [campo]: randomUUID() } });
    expect(await getConteoLineasAction({ conteoId })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });

  it.each(['sin autor', 'sin cantidad'])('rechaza segunda pasada con primera captura %s', async caso => {
    const { conteoId, stockId, productoId } = await fixture(12, true);
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { estado: 'CONTEO_1' } });
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: {
      conteo1: caso === 'sin cantidad' ? null : 12,
      usuario1Id: caso === 'sin autor' ? null : randomUUID(), conteo2: null,
    } });
    const result = await registrarConteoAction({ conteoId, lineas: [{ productoId, cantidad: 12 }] });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_1', saldo: 10, ajustes: 0, kardex: [] });
    expect(await prisma.conteoLinea.findFirstOrThrow({ where: { conteoId } })).toMatchObject({ conteo2: null, usuario2Id: null });
    expect(result).toMatchObject({ success: false, error: { code: 'CAPTURA_INCOMPLETA' } });
  });

  it('registra dos capturas ciegas legítimas de cero con autores distintos', async () => {
    const { conteoId, stockId, productoId } = await fixture(12, true);
    const segundo = await prisma.user.create({ data: { name: nombre, email: `${randomUUID()}@test.local`, password: 'fixture' } });
    const primero = control.user!;
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { estado: 'BORRADOR' } });
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { conteo1: null, conteo2: null } });
    const entrada = { conteoId, lineas: [{ productoId, cantidad: 0 }] };
    try {
      expect((await registrarConteoAction(entrada)).success).toBe(true);
      const ciega = expectActionSuccess(await getConteoLineasAction({ conteoId })).data;
      expect(ciega.lineas[0]).not.toHaveProperty('conteo1');
      expect(await registrarConteoAction(entrada)).toMatchObject({ success: false, error: { code: 'MISMO_CONTADOR' } });
      control.user = { ...primero, userId: segundo.userId };
      expect((await registrarConteoAction(entrada)).success).toBe(true);
      expect(await prisma.conteoLinea.findFirstOrThrow({ where: { conteoId } })).toMatchObject({
        conteo1: 0, conteo2: 0, usuario1Id: primero.userId, usuario2Id: segundo.userId,
      });
      expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
    } finally {
      control.user = primero;
      await prisma.user.delete({ where: { userId: segundo.userId } });
    }
  });

  it('no permite reemplazar una pasada inexistente por el valor final', async () => {
    const { conteoId, stockId, productoId } = await fixture(12, true);
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { conteo2: null } });
    const result = await conciliarConteoAction({ conteoId, finales: [{ productoId, contadoFinal: 12 }] });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
    expect(result).toMatchObject({ success: false, error: { code: 'CAPTURA_INCOMPLETA' } });
  });

  it('revierte la transición si faltan valores finales y permite volver a conciliar', async () => {
    const { conteoId, stockId, productoId } = await fixture(11);
    expect(expectActionFailure(await conciliarConteoAction({ conteoId, finales: [] })).error.code)
      .toBe('VARIANZA_SIN_RESOLVER');
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
    expect(expectActionSuccess(await conciliarConteoAction({
      conteoId, finales: [{ productoId, contadoFinal: 12 }],
    })).data).toMatchObject({ ajustes: 1, estado: 'AJUSTADO' });
  });
  it.each(['duplicado', 'fuera'])('rechaza final %s sin aplicar ajustes', async (caso) => {
    const { conteoId, stockId, productoId } = await fixture();
    const finales = [{ productoId, contadoFinal: 12 },
      { productoId: caso === 'duplicado' ? productoId : randomUUID(), contadoFinal: 13 }];
    const result = await conciliarConteoAction({ conteoId, finales });
    expect(result).toMatchObject({ success: false, error: {
      code: caso === 'duplicado' ? 'PRODUCTO_DUPLICADO' : 'PRODUCTO_FUERA_CONTEO',
    } });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
  });

  it('registra cada salida por la hoja realmente descontada y conserva reservas', async () => {
    const { conteoId, stockId, productoId } = await fixture();
    const general = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: 'Hoja prueba A', tipo: 'HOJA' } });
    const estante = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: 'Hoja prueba B', tipo: 'HOJA' } });
    const hojas = [general.id, estante.id].sort();
    await prisma.stockUbicacionDetalle.createMany({ data: hojas.map((ubicacionHijaId, i) => ({
      tenantId, almacenId, productoId, ubicacionHijaId, cantidad: 5,
      cantidadReservada: i === 0 ? 2 : 0, cantidadDisponible: i === 0 ? 3 : 5,
    })) });
    await prisma.stockUbicacion.update({ where: { id: stockId }, data: { cantidadReservada: 2, cantidadDisponible: 8 } });
    const result = await conciliarConteoAction({ conteoId, finales: [{ productoId, contadoFinal: 4 }] });
    expect(result.success).toBe(true);
    const detalle = await prisma.stockUbicacionDetalle.findMany({ where: { tenantId, productoId }, orderBy: { ubicacionHijaId: 'asc' } });
    expect(detalle.map(h => [h.cantidad, h.cantidadReservada])).toEqual([[2, 2], [2, 0]]);
    const movs = await prisma.stockMoveLine.findMany({ where: { tenantId, origenId: conteoId }, orderBy: { ubicacionHijaId: 'asc' } });
    expect(movs.map(m => [m.ubicacionHijaId, m.cantidad, Number(m.costoUnitario)])).toEqual(hojas.map(id => [id, -3, 100]));
    expect(movs.every(m => /-HOJA-\d+$/.test(m.secuencia))).toBe(true);
  });

  it.each(['inicio', 'conciliación'])('rechaza %s en PV de otra empresa', async operacion => {
    const otro = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
    const pv = await prisma.puntoDeVenta.create({ data: { tenantId: otro.tenantId, nombre: 'PV ajeno' } });
    try {
      const ubicacion = { tipoUbicacion: 'punto_venta' as const, ubicacionId: pv.pvId };
      if (operacion === 'inicio') {
        expect(await iniciarConteoAction(ubicacion)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
      } else {
        const { conteoId, stockId, productoId } = await fixture();
        await prisma.conteoInventario.update({ where: { id: conteoId }, data: ubicacion });
        expect(await conciliarConteoAction({ conteoId, finales: [{ productoId, contadoFinal: 12 }] }))
          .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
        expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
      }
    } finally {
      await prisma.puntoDeVenta.delete({ where: { pvId: pv.pvId } });
      await prisma.tenant.delete({ where: { tenantId: otro.tenantId } });
    }
  });

  it('rechaza la conciliación histórica con una referencia a producto inexistente incluso sin varianza', async () => {
    const { conteoId, stockId } = await fixture();
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { productoId: randomUUID(), conteo1: 10, conteo2: 10 } });
    expect(await conciliarConteoAction({ conteoId, finales: [] }))
      .toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
  });

  it.each([0, 6])('rechaza abrir conteo por hoja si faltan unidades por desglosar (%s detalladas)', async cantidad => {
    const { conteoId, stockId, productoId, ubicacionId } = await fixture(12, true);
    await prisma.conteoInventario.delete({ where: { id: conteoId } });
    const hoja = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacionId, nombre: 'Hoja', tipo: 'HOJA' } });
    if (cantidad) await prisma.stockUbicacionDetalle.create({ data: {
      tenantId, almacenId: ubicacionId, ubicacionHijaId: hoja.id, productoId,
      cantidad, cantidadDisponible: cantidad,
    } });
    expect(await iniciarConteoAction({ tipoUbicacion: 'almacen', ubicacionId, ubicacionHijaId: hoja.id }))
      .toMatchObject({ success: false, error: { code: 'STOCK_DETALLE_INCONSISTENTE' } });
    expect(await prisma.conteoInventario.count({ where: { tenantId, ubicacionId } })).toBe(0);
    expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stockId } })).cantidad).toBe(10);
    expect(await prisma.stockUbicacionDetalle.count({ where: { tenantId, almacenId: ubicacionId } })).toBe(cantidad ? 1 : 0);
  });

  it('rechaza reserva agregada sin su correspondiente detalle por hoja', async () => {
    const { conteoId, stockId, productoId, ubicacionId } = await fixture(12, true);
    await prisma.conteoInventario.delete({ where: { id: conteoId } });
    const hoja = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacionId, nombre: 'Hoja', tipo: 'HOJA' } });
    await prisma.stockUbicacion.update({ where: { id: stockId }, data: { cantidadReservada: 4, cantidadDisponible: 6 } });
    await prisma.stockUbicacionDetalle.create({ data: {
      tenantId, almacenId: ubicacionId, ubicacionHijaId: hoja.id, productoId, cantidad: 10, cantidadDisponible: 10,
    } });
    expect(await iniciarConteoAction({ tipoUbicacion: 'almacen', ubicacionId, ubicacionHijaId: hoja.id }))
      .toMatchObject({ success: false, error: { code: 'STOCK_DETALLE_INCONSISTENTE' } });
    expect(await prisma.conteoInventario.count({ where: { tenantId, ubicacionId } })).toBe(0);
  });

  it('no asigna diez unidades legacy a una hoja al conciliar un conteo histórico de cero a tres', async () => {
    const { conteoId, stockId, productoId, ubicacionId } = await fixture(12, true);
    const hoja = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacionId, nombre: 'Hoja', tipo: 'HOJA' } });
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { ubicacionHijaId: hoja.id } });
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { teorico: 0, conteo1: 3, conteo2: 3 } });
    const result = await conciliarConteoAction({ conteoId, finales: [] });
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
    expect(await prisma.stockUbicacionDetalle.count({ where: { tenantId, productoId } })).toBe(0);
    expect(result).toMatchObject({ success: false, error: { code: 'STOCK_DETALLE_INCONSISTENTE' } });
  });

  it('permite un sobrante de tres en una hoja vacía si las diez unidades ya están desglosadas en otra', async () => {
    const { conteoId, stockId, productoId, ubicacionId } = await fixture(12, true);
    const a = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacionId, nombre: 'A', tipo: 'HOJA' } });
    const b = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacionId, nombre: 'B', tipo: 'HOJA' } });
    await prisma.stockUbicacionDetalle.create({ data: {
      tenantId, almacenId: ubicacionId, ubicacionHijaId: a.id, productoId, cantidad: 10, cantidadDisponible: 10,
    } });
    await prisma.conteoInventario.update({ where: { id: conteoId }, data: { ubicacionHijaId: b.id } });
    await prisma.conteoLinea.updateMany({ where: { conteoId }, data: { teorico: 0, conteo1: 3, conteo2: 3 } });
    expect((await conciliarConteoAction({ conteoId, finales: [] })).success).toBe(true);
    expect(await balance(conteoId, stockId)).toEqual({ estado: 'AJUSTADO', saldo: 13, ajustes: 1, kardex: [3] });
    const detalles = await prisma.stockUbicacionDetalle.findMany({ where: { tenantId, productoId } });
    expect(new Map(detalles.map(d => [d.ubicacionHijaId, d.cantidad]))).toEqual(new Map([[a.id, 10], [b.id, 3]]));
  });

  it.each(['misma hoja', 'almacén y hoja'])('dos aperturas concurrentes con alcance %s no crean conteos superpuestos', async alcance => {
    const ubicacion = await prisma.almacen.create({ data: { tenantId, nombre: randomUUID() } });
    const hoja = await prisma.ubicacion.create({ data: { tenantId, almacenId: ubicacion.almacenId, nombre: 'Hoja', tipo: 'HOJA' } });
    const base = { tipoUbicacion: 'almacen' as const, ubicacionId: ubicacion.almacenId };
    const gateA = detenerTrasLectura();
    const a = iniciarConteoAction({ ...base, ubicacionHijaId: hoja.id });
    await gateA.lectura;
    const gateB = detenerTrasLectura();
    const b = iniciarConteoAction(alcance === 'misma hoja' ? { ...base, ubicacionHijaId: hoja.id } : base);
    await gateB.lectura;
    gateA.liberar();
    gateB.liberar();
    const resultados = await Promise.all([a, b]);
    expect(resultados.map(r => r.success).sort()).toEqual([false, true]);
    expect(resultados.find(r => !r.success)?.error.code).toMatch(/CONFLICT|CONTEO_ACTIVO/);
    expect(await prisma.conteoInventario.count({ where: { tenantId, ubicacionId: ubicacion.almacenId } })).toBe(1);
  });

  it('un conteo agregado activo excluye la apertura por hoja y viceversa, pero hojas distintas pueden coexistir', async () => {
    const ubicacion = await prisma.almacen.create({ data: { tenantId, nombre: randomUUID() } });
    const [a, b] = await Promise.all(['A', 'B'].map(nombre => prisma.ubicacion.create({
      data: { tenantId, almacenId: ubicacion.almacenId, nombre, tipo: 'HOJA' },
    })));
    const base = { tipoUbicacion: 'almacen' as const, ubicacionId: ubicacion.almacenId };
    const abierto = expectActionSuccess(await iniciarConteoAction(base)).data;
    expect(await iniciarConteoAction({ ...base, ubicacionHijaId: a.id })).toMatchObject({ success: false, error: { code: 'CONTEO_ACTIVO' } });
    await cancelarConteoAction({ conteoId: abierto.id });
    expect((await iniciarConteoAction({ ...base, ubicacionHijaId: a.id })).success).toBe(true);
    expect(await iniciarConteoAction(base)).toMatchObject({ success: false, error: { code: 'CONTEO_ACTIVO' } });
    expect((await iniciarConteoAction({ ...base, ubicacionHijaId: b.id })).success).toBe(true);
    expect(await prisma.conteoInventario.count({ where: { tenantId, ubicacionId: ubicacion.almacenId, estado: 'BORRADOR' } })).toBe(2);
  });

  async function prepararAjuste() {
    const almacen = await prisma.almacen.create({ data: { tenantId, nombre: randomUUID() } });
    const producto = await prisma.producto.create({ data: {
      tenantId, nombre, categoriaId, almacenId: almacen.almacenId, stock: 10, precioCosto: 100, precioVenta: 200,
    } });
    const ubicacion = { tipoUbicacion: 'almacen' as const, ubicacionId: almacen.almacenId };
    const stock = await prisma.stockUbicacion.create({ data: { tenantId, productoId: producto.id, ...ubicacion,
      cantidad: 10, cantidadDisponible: 10 } });
    const ajustar = () => createAjusteAction({ productoId: producto.id, ...ubicacion, motivo: 'DANO', cantidadContada: 7 });
    const saldo = () => prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } });
    return { ubicacion, productoId: producto.id, ajustar, saldo };
  }

  it('no aplica un ajuste que leyó ausencia de conteo antes de que se abra', async () => {
    const f = await prepararAjuste();
    const gate = detenerTrasLectura();
    const tardio = f.ajustar();
    await gate.lectura;
    try {
      expect((await iniciarConteoAction(f.ubicacion)).success).toBe(true);
    } finally { gate.liberar(); }
    const r = await tardio;
    expect(r).toMatchObject({ success: false, error: { code: expect.stringMatching(/CONFLICT|CONTEO_ACTIVO/) } });
    expect((await f.saldo()).cantidad).toBe(10);
    expect(await prisma.ajusteInventario.count({ where: { tenantId, productoId: f.productoId } })).toBe(0);
  });

  it('apertura con snapshot anterior a un ajuste no puede dejar un teórico obsoleto', async () => {
    const f = await prepararAjuste();
    const gate = detenerTrasLectura();
    const tardio = iniciarConteoAction(f.ubicacion);
    await gate.lectura;
    try {
      expect((await f.ajustar()).success).toBe(true);
    } finally { gate.liberar(); }
    const r = await tardio;
    expect((await f.saldo()).cantidad).toBe(7);
    if (r.success) {
      const lineas = await prisma.conteoLinea.findMany({ where: { conteoId: r.data.id, productoId: f.productoId } });
      expect(lineas.map(l => l.teorico)).toEqual([7]);
    } else {
      expect(r.error.code).toMatch(/CONFLICT|CONTEO_ACTIVO/);
      expect(await prisma.conteoInventario.count({ where: { tenantId, ubicacionId: f.ubicacion.ubicacionId } })).toBe(0);
    }
  });

  it('no revierte un ajuste manual mientras la ubicación tiene conteo activo', async () => {
    const f = await prepararAjuste();
    const ajuste = expectActionSuccess(await f.ajustar()).data;
    expect((await iniciarConteoAction(f.ubicacion)).success).toBe(true);
    expect(await anularAjusteAction(ajuste.id)).toMatchObject({ success: false, error: { code: 'CONTEO_ACTIVO' } });
    expect((await f.saldo()).cantidad).toBe(7);
    expect(await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: ajuste.id } })).toMatchObject({ estado: 'APLICADO' });
  });

  it('si una anulación leyó ausencia de conteo y luego se abre, no modifica el saldo capturado', async () => {
    const f = await prepararAjuste();
    const ajuste = expectActionSuccess(await f.ajustar()).data;
    const gate = detenerTrasLectura();
    const tardia = anularAjusteAction(ajuste.id);
    await gate.lectura;
    try {
      expect((await iniciarConteoAction(f.ubicacion)).success).toBe(true);
    } finally { gate.liberar(); }
    expect(await tardia).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
    expect((await f.saldo()).cantidad).toBe(7);
    expect(await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: ajuste.id } })).toMatchObject({ estado: 'APLICADO' });
    expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: ajuste.id, secuencia: { startsWith: 'REV-' } } })).toBe(0);
  });

  async function movimientoDuranteConteo(f: { productoId: string; ubicacionId: string }, delta: number) {
    await prisma.$transaction(async tx => {
      const datos = { tenantId, productoId: f.productoId, tipoUbicacion: 'almacen' as const, ubicacionId: f.ubicacionId };
      await upsertStockUbicacion(tx, { ...datos, modo: 'increment', delta });
      await registrarMovimiento(tx, { ...datos, tipoOrigen: 'VENTA', origenId: randomUUID(),
        cantidad: delta, costoUnitario: 100, secuencia: 'ITEM-0', creadoPorId: userId });
    });
  }

  it.each([7, 10])('rechaza conciliación con stock que cambió durante el conteo (final %s)', async fin => {
    const f = await fixture(12, true);
    await movimientoDuranteConteo(f, -3);
    const r = await conciliarConteoAction({ conteoId: f.conteoId, finales: [{ productoId: f.productoId, contadoFinal: fin }] });
    expect(r).toMatchObject({ success: false, error: { code: 'CONTEO_OBSOLETO' } });
    expect(await balance(f.conteoId, f.stockId)).toEqual({ estado: 'CONTEO_2', saldo: 7, ajustes: 0, kardex: [] });
    expect(await prisma.conteoLinea.findFirstOrThrow({ where: { conteoId: f.conteoId } })).toMatchObject({ contadoFinal: null, ajusteId: null });
  });

  it('rechaza saldo cambiado y repuesto durante el conteo aunque el neto sea cero', async () => {
    const f = await fixture(12, true);
    await movimientoDuranteConteo(f, -2);
    await movimientoDuranteConteo(f, 2);
    expect(await conciliarConteoAction({ conteoId: f.conteoId, finales: [] }))
      .toMatchObject({ success: false, error: { code: 'CONTEO_OBSOLETO' } });
    expect(await balance(f.conteoId, f.stockId)).toEqual({ estado: 'CONTEO_2', saldo: 10, ajustes: 0, kardex: [] });
  });

  it('la venta que gana tras lectura de la cabecera invalida la conciliación no confirmada', async () => {
    const f = await fixture(12, true);
    const gate = detenerTrasLectura();
    const tardia = conciliarConteoAction({ conteoId: f.conteoId, finales: [] });
    await gate.lectura;
    try { await movimientoDuranteConteo(f, -3); } finally { gate.liberar(); }
    expect(await tardia).toMatchObject({ success: false, error: { code: 'CONTEO_OBSOLETO' } });
    expect(await balance(f.conteoId, f.stockId)).toEqual({ estado: 'CONTEO_2', saldo: 7, ajustes: 0, kardex: [] });
  });

  it('si el escritor de stock ya tiene la fila bloqueada, la conciliación espera y verifica el saldo confirmado', async () => {
    const f = await fixture(12, true);
    let liberar!: () => void;
    let lista!: () => void;
    const escrita = new Promise<void>(resolve => { lista = resolve; });
    const continuar = new Promise<void>(resolve => { liberar = resolve; });
    const venta = prisma.$transaction(async tx => {
      const datos = { tenantId, productoId: f.productoId, tipoUbicacion: 'almacen' as const, ubicacionId: f.ubicacionId };
      await upsertStockUbicacion(tx, { ...datos, modo: 'increment', delta: -3 });
      await registrarMovimiento(tx, { ...datos, tipoOrigen: 'VENTA', origenId: randomUUID(), cantidad: -3,
        costoUnitario: 100, secuencia: 'ITEM-0', creadoPorId: userId });
      lista();
      await continuar;
    });
    await escrita;
    const observador = new Client({ connectionString: dbUrl });
    await observador.connect();
    const conciliacion = conciliarConteoAction({ conteoId: f.conteoId, finales: [] });
    let bloqueado = false;
    try {
      for (let i = 0; i < 100 && !bloqueado; i++) {
        const { rows } = await observador.query(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"StockUbicacion"%FOR UPDATE%'`);
        bloqueado = rows[0].n > 0;
        if (!bloqueado) await wait(20);
      }
    } finally { liberar(); await observador.end(); }
    await venta;
    expect(bloqueado).toBe(true);
    expect(await conciliacion).toMatchObject({ success: false, error: { code: 'CONTEO_OBSOLETO' } });
    expect(await balance(f.conteoId, f.stockId)).toEqual({ estado: 'CONTEO_2', saldo: 7, ajustes: 0, kardex: [] });
  });

  it('detecta diferencia física aunque un escritor legacy no registrara Kardex', async () => {
    const f = await fixture(12, true);
    await prisma.$transaction(tx => upsertStockUbicacion(tx, { tenantId, productoId: f.productoId,
      tipoUbicacion: 'almacen', ubicacionId: f.ubicacionId, modo: 'increment', delta: -3 }));
    expect(await conciliarConteoAction({ conteoId: f.conteoId, finales: [] }))
      .toMatchObject({ success: false, error: { code: 'CONTEO_OBSOLETO' } });
    expect(await balance(f.conteoId, f.stockId)).toEqual({ estado: 'CONTEO_2', saldo: 7, ajustes: 0, kardex: [] });
  });

  it('conciliación de sobrante desde saldo ausente reclama cero y escribe una sola entrada', async () => {
    const f = await fixture(12, true);
    await prisma.stockUbicacion.delete({ where: { id: f.stockId } });
    await prisma.conteoLinea.updateMany({ where: { conteoId: f.conteoId }, data: { teorico: 0, conteo1: 3, conteo2: 3 } });
    expect((await conciliarConteoAction({ conteoId: f.conteoId, finales: [] })).success).toBe(true);
    const saldo = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId: f.productoId, ubicacionId: f.ubicacionId } });
    expect(await balance(f.conteoId, saldo.id)).toEqual({ estado: 'AJUSTADO', saldo: 3, ajustes: 1, kardex: [3] });
  });

});
