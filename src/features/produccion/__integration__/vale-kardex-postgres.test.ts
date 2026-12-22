import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { GET as listHttp, POST } from '@/app/api/produccion/vales/route';
import { GET as getHttp, PATCH, DELETE } from '@/app/api/produccion/vales/[id]/route';
import { createValeSalida, anularValeSalida, getValesSalida, getValeSalida, updateValeSalida } from '@/lib/api/produccion/vales';

const { actor } = vi.hoisted(() => ({
  actor: { userId: '', tenantId: '', role: 'user', tenantRole: 'manager', permissions: new Set(['produccion.vales.gestionar']) },
}));
vi.mock('@/lib/auth-middleware', () => ({
  withAuth: (handler: Function) => (request: NextRequest, context: unknown) => handler(request, context, actor),
  withAuthPost: (handler: Function) => (request: NextRequest, context: unknown) => handler(request, context, actor),
  withAuthGet: (handler: Function) => (request: NextRequest, context: unknown) => handler(request, context, actor),
}));
vi.mock('@/lib/api/client', () => ({ getAuthenticatedContext: async () => actor }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => actor }));

assertDisposableDatabase(process.env);

describe('Vales de salida: saldo, documento y Kardex PostgreSQL', () => {
  let almacenId: string;
  let categoriaId: string;
  const label = 'vale-kardex-' + randomUUID();
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId: actor.tenantId } = await prisma.tenant.create({ data: { nombre: label, slug: label } }));
    ({ userId: actor.userId } = await prisma.user.create({
      data: { name: label, email: label + '@test.invalid', password: 'fixture' },
    }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId: actor.tenantId, nombre: label } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId: actor.tenantId, nombre: label } }));
  });
  afterAll(() => prisma.$disconnect());

  async function fixture() {
    const tenantId = actor.tenantId;
    const { id: productoId } = await prisma.producto.create({
      data: { tenantId, almacenId, categoriaId, nombre: label + randomUUID(), precioCosto: 70, precioVenta: 100, stock: 10 },
    });
    const { id } = await prisma.stockUbicacion.create({
      data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, cantidad: 10, cantidadDisponible: 10 },
    });
    const payload = { concepto: label, items: [{ productoId, cantidad: 2 }, { productoId, cantidad: 1 }] };
    const saldo = () => prisma.stockUbicacion.findUniqueOrThrow({ where: { id } });
    return { productoId, payload, saldo };
  }

  const crearHttp = async (payload: object) => {
    const res = await POST(new NextRequest('http://localhost/api/produccion/vales', {
      method: 'POST', body: JSON.stringify(payload),
    }), {});
    expect(res.status).toBe(201);
    return (await res.json()).valeSalidaId as string;
  };

  it('POST registra dos salidas de 2 y 1, después DELETE revierte el mismo costo sin borrar el vale', async () => {
    const { productoId, payload, saldo } = await fixture();
    const id = await crearHttp(payload);
    expect(await saldo()).toMatchObject({ cantidad: 7, cantidadDisponible: 7 });
    const movimientos = () => prisma.stockMoveLine.findMany({ where: { tenantId: actor.tenantId, productoId, origenId: id } });
    expect((await movimientos()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-2, -1]);
    await prisma.producto.update({ where: { id: productoId }, data: { precioCosto: 99 } });
    const borrar = () => DELETE(new NextRequest('http://localhost/api/produccion/vales/' + id, { method: 'DELETE' }), { params: Promise.resolve({ id }) });
    const actual = await Promise.all([borrar(), borrar()]);
    expect(actual.map(r => r.status).sort()).toEqual([200, 400]);
    expect(await saldo()).toMatchObject({ cantidad: 10, cantidadDisponible: 10 });
    expect(await prisma.valeSalida.findUniqueOrThrow({ where: { valeSalidaId: id } })).toMatchObject({ estado: 'anulada' });
    const moves = await movimientos();
    expect(moves.map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-2,-1,1,2]);
    expect(moves.every(m => Number(m.costoUnitario) === 70)).toBe(true);
  });

  it('restituye cada hoja original, no General, y revierte cuando una segunda línea agota saldo', async () => {
    const { productoId, payload, saldo } = await fixture();
    const tenantId = actor.tenantId;
    const hojas = await Promise.all(['a', 'b'].map(async (nombre, index) => {
      const { id } = await prisma.ubicacion.create({ data: {
        tenantId, almacenId, nombre: randomUUID() + nombre, tipo: 'HOJA',
      } });
      await prisma.stockUbicacionDetalle.create({ data: {
        tenantId, productoId, almacenId, ubicacionHijaId: id,
        cantidad: index === 0 ? 2 : 8, cantidadDisponible: index === 0 ? 2 : 8,
      } });
      return id;
    }));
    const detalle = () => prisma.stockUbicacionDetalle.findMany({ where: { tenantId, productoId }, orderBy: { ubicacionHijaId: 'asc' } });
    const before = (await detalle()).map(h => [h.ubicacionHijaId, h.cantidad]);
    const res = await POST(new NextRequest('http://localhost/api/produccion/vales', {
      method: 'POST', body: JSON.stringify({ ...payload, items: [{ productoId, cantidad: 6 }, { productoId, cantidad: 5 }] }),
    }), {});
    expect(res.status).toBe(400);
    expect(await saldo()).toMatchObject({ cantidad: 10 });
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId } })).toBe(0);
    const id = await crearHttp(payload);
    const moves = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId, origenId: id } });
    expect(moves.reduce((sum, m) => sum + m.cantidad, 0)).toBe(-3);
    expect(moves.every(m => m.ubicacionHijaId && hojas.includes(m.ubicacionHijaId))).toBe(true);
    await anularValeSalida(id);
    expect((await detalle()).map(h => [h.ubicacionHijaId, h.cantidad])).toEqual(before);
    expect(await saldo()).toMatchObject({ cantidad: 10 });
  });

  it('conserva un vale histórico sin Kardex y no inventa una entrada', async () => {
    const { productoId, saldo } = await fixture();
    const tenantId = actor.tenantId;
    const valeSalidaId = randomUUID();
    await prisma.valeSalida.create({ data: { valeSalidaId, tenantId, concepto: label, estado: 'COMPLETADA', updatedAt: new Date() } });
    await prisma.valeSalidaItem.create({ data: {
      valeSalidaItemId: randomUUID(), tenantId, valeSalidaId, productoId, cantidad: 3,
      sourceTipoUbicacion: 'almacen', sourceUbicacionId: almacenId,
    } });
    await expect(anularValeSalida(valeSalidaId)).rejects.toMatchObject({ status: 400 });
    expect(await saldo()).toMatchObject({ cantidad: 10 });
    expect(await prisma.valeSalida.findUniqueOrThrow({ where: { valeSalidaId } })).toMatchObject({ estado: 'COMPLETADA' });
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId } })).toBe(0);
  });

  it('Server Action crea el mismo débito físico que HTTP', async () => {
    const { productoId, payload, saldo } = await fixture();
    const vale = await createValeSalida(payload);
    expect(await saldo()).toMatchObject({ cantidad: 7, cantidadDisponible: 7 });
    expect(await prisma.stockMoveLine.count({ where: { tenantId: actor.tenantId, productoId, origenId: vale.valeSalidaId } })).toBe(2);
  });

  it('Server Action conserva documento y restaura saldo del vale emitido por HTTP', async () => {
    const { payload, saldo } = await fixture();
    const id = await crearHttp(payload);
    await anularValeSalida(id);
    expect(await saldo()).toMatchObject({ cantidad: 10, cantidadDisponible: 10 });
    expect(await prisma.valeSalida.findUnique({ where: { valeSalidaId: id } })).toMatchObject({ estado: 'anulada' });
  });

  it('Server Actions exigen permiso también para consultar y editar', async () => {
    const { payload } = await fixture();
    const id = await crearHttp(payload);
    actor.permissions.clear();
    try {
      await expect(getValesSalida()).rejects.toMatchObject({ status: 403 });
      await expect(getValeSalida(id)).rejects.toMatchObject({ status: 403 });
      await expect(updateValeSalida(id, { concepto: 'Sin permiso' })).rejects.toMatchObject({ status: 403 });
    } finally {
      actor.permissions.add('produccion.vales.gestionar');
    }
  });

  it('no edita vales completados y conserva el documento y stock', async () => {
    const { payload, saldo } = await fixture();
    const id = await crearHttp(payload);
    await expect(updateValeSalida(id, { concepto: 'Alterado' })).rejects.toMatchObject({ status: 400 });
    expect(await prisma.valeSalida.findUniqueOrThrow({ where: { valeSalidaId: id } })).toMatchObject({
      concepto: label, estado: 'COMPLETADA',
    });
    expect(await saldo()).toMatchObject({ cantidad: 7 });
  });

  it('valida el concepto de un vale pendiente', async () => {
    const valeSalidaId = randomUUID();
    await prisma.valeSalida.create({ data: {
      valeSalidaId, tenantId: actor.tenantId, concepto: 'Concepto ' + valeSalidaId, estado: 'pendiente', updatedAt: new Date(),
    } });
    await expect(updateValeSalida(valeSalidaId, { concepto: '' })).rejects.toMatchObject({ status: 400 });
  });

  it('encuentra un vale pendiente por coincidencia parcial sin distinguir mayúsculas', async () => {
    const valeSalidaId = randomUUID();
    await prisma.valeSalida.create({ data: { valeSalidaId, tenantId: actor.tenantId, concepto: 'Concepto ' + valeSalidaId, estado: 'pendiente', updatedAt: new Date() } });
    await expect(updateValeSalida(valeSalidaId, { concepto: 'Editado ' + valeSalidaId })).resolves.toMatchObject({ concepto: 'Editado ' + valeSalidaId });
    expect(await getValesSalida({ concepto: valeSalidaId.toUpperCase(), estado: 'pendiente' })).toEqual([
      expect.objectContaining({ valeSalidaId }),
    ]);
  });

  it('oculta un vale con una línea de otro tenant y no permite editarlo', async () => {
    const { productoId } = await fixture();
    const valeSalidaId = randomUUID();
    await prisma.valeSalida.create({ data: { valeSalidaId, tenantId: actor.tenantId, concepto: valeSalidaId, estado: 'pendiente', updatedAt: new Date() } });
    const foreign = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
    await prisma.valeSalidaItem.create({ data: {
      valeSalidaItemId: randomUUID(), tenantId: foreign.tenantId, valeSalidaId, productoId, cantidad: 1,
    } });
    await expect(getValeSalida(valeSalidaId)).rejects.toMatchObject({ status: 404 });
    expect(await getValesSalida({ concepto: valeSalidaId })).toEqual([]);
    await expect(updateValeSalida(valeSalidaId, { concepto: 'Alterado' })).rejects.toMatchObject({ status: 404 });
  });
  it('HTTP y Server Action aplican el mismo contrato de edición pendiente', async () => {
    const valeSalidaId = randomUUID();
    await prisma.valeSalida.create({ data: {
      valeSalidaId, tenantId: actor.tenantId, concepto: label, estado: 'PENDIENTE', updatedAt: new Date(),
    } });
    const ctx = { params: Promise.resolve({ id: valeSalidaId }) };
    const request = (data: object) => PATCH(new NextRequest('http://localhost/api/produccion/vales/' + valeSalidaId, {
      method: 'PATCH', body: JSON.stringify(data),
    }), ctx);
    expect((await request({ concepto: '' })).status).toBe(400);
    expect((await request({ concepto: valeSalidaId })).status).toBe(200);
    const direct = await getValeSalida(valeSalidaId);
    const response = await getHttp(new NextRequest('http://localhost/api/produccion/vales/' + valeSalidaId), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(JSON.parse(JSON.stringify(direct)));
    const list = await listHttp(new NextRequest('http://localhost/api/produccion/vales?concepto=' + valeSalidaId), {});
    expect(await list.json()).toEqual(JSON.parse(JSON.stringify(await getValesSalida({ concepto: valeSalidaId }))));
  });
});
