import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { cancelarConteoAction, conciliarConteoAction, iniciarConteoAction, registrarConteoAction } from '@/features/inventario/actions-conteos';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';
import {
  assertDisposableDatabase, assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const control = vi.hoisted(() => ({
  user: null as AuthenticatedUser | null,
  lecturas: [] as Array<{ leida: () => void; continuar: Promise<void> }>,
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => control.user }));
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
assertDisposableDatabase(process.env);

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
      tenantRole: 'manager', isActive: true, planFeatures: { 'conteo-fisico': true, 'ubicaciones-avanzadas': true },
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

  async function fixture(conteo2 = 12) {
    const producto = await prisma.producto.create({ data: {
      tenantId, nombre, categoriaId, almacenId, stock: 10, precioCosto: 100, precioVenta: 200,
    } });
    const stock = await prisma.stockUbicacion.create({ data: {
      tenantId, productoId: producto.id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
      cantidad: 10, cantidadDisponible: 10,
    } });
    const conteo = await prisma.conteoInventario.create({ data: {
      tenantId, tipoUbicacion: 'almacen', ubicacionId: almacenId, estado: 'CONTEO_2',
      lineas: { create: { tenantId, productoId: producto.id, teorico: 10, conteo1: 12, conteo2 } },
    } });
    return { conteoId: conteo.id, stockId: stock.id, productoId: producto.id };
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
    expect(movs.map(m => [m.ubicacionHijaId, m.cantidad, m.costoUnitario])).toEqual(hojas.map(id => [id, -3, 100]));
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

});
