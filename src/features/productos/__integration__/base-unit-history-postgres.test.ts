import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { updateProductoAction } from '@/features/productos/actions-crud';
import { expectActionFailure } from '@/test/action-response';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }));
vi.mock('@/lib/server-actions/get-current-user', () => ({
  getCurrentUser: async () => auth.user,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
assertDisposableDatabase(process.env);

describe('Cambio de unidad base y cantidades persistidas — PostgreSQL', () => {
  const prefix = `r10-${randomUUID()}`;
  let tenantId = '';
  let categoriaId: string;
  let almacenId: string;
  let puntoDeVentaId: string;
  let gramos: string;
  let kilos: string;

  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName",
        inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    ({ tenantId } = await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } }));
    ({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre: prefix } }));
    ({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre: prefix } }));
    ({ pvId: puntoDeVentaId } = await prisma.puntoDeVenta.create({
      data: { tenantId, nombre: prefix },
    }));
    const unit = async (nombre: string, simbolo: string) => (await prisma.unidad.create({
      data: { tenantId, nombre, simbolo, dimension: 'MASS' },
    })).unidadId;
    gramos = await unit('Gramo', 'g');
    kilos = await unit('Kilogramo', 'kg');
    auth.user = {
      userId: prefix, name: prefix, email: `${prefix}@test.local`, role: 'regularUser',
      isActive: true, tenantId, tenantRole: 'manager', planFeatures: { unidades: true },
    };
  });

  afterAll(async () => {
    if (tenantId) {
      await prisma.venta.deleteMany({ where: { tenantId } });
      await prisma.producto.deleteMany({ where: { tenantId } });
      await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
      await prisma.unidad.deleteMany({ where: { tenantId } });
      await prisma.categoria.deleteMany({ where: { tenantId } });
      await prisma.almacen.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { tenantId } });
    }
    await prisma.$disconnect();
  });

  const producto = (unidadId: string, stock = 0) => prisma.producto.create({
    data: { tenantId, categoriaId, almacenId, unidadId, stock, nombre: prefix,
      precioCosto: 10, precioVenta: 20 },
  });

  it('#32 no reinterpreta un saldo que solo consta por ubicación', async () => {
    const { id } = await producto(kilos);
    const { id: saldoId } = await prisma.stockUbicacion.create({
      data: { tenantId, productoId: id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
        cantidad: 2, cantidadDisponible: 2 },
    });
    const result = await updateProductoAction({ id, unidadId: gramos });
    expect(result.success).toBe(false);
    expect(expectActionFailure(result).error?.code).toBe('UNIDAD_BASE_EN_USO');
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({ unidadId: kilos });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldoId } }))
      .toMatchObject({ cantidad: 2, cantidadDisponible: 2 });
  });

  it.each([false, true])('#33 preserva la unidad de la venta con ítems=%s aunque el saldo sea cero', async (conItems) => {
    const { id } = await producto(gramos);
    await prisma.venta.create({
      data: { tenantId, puntoDeVentaId, productoId: conItems ? null : id, cantidad: 1000, total: 1000,
        ...(conItems && { items: { create: {
          productoId: id, cantidad: 1000, precioUnitario: 1, total: 1000, unidadBaseIdSnapshot: gramos,
        } } }),
      },
    });
    const result = await updateProductoAction({ id, unidadId: kilos });
    expect(result.success).toBe(false);
    expect(expectActionFailure(result).error?.code).toBe('UNIDAD_BASE_EN_USO');
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ unidadId: gramos, stock: 0 });
  });

  it('permite corregir la unidad de un producto sin uso', async () => {
    const { id } = await producto(gramos);
    expect((await updateProductoAction({ id, unidadId: kilos })).success).toBe(true);
    expect(await prisma.producto.findUniqueOrThrow({ where: { id } })).toMatchObject({ unidadId: kilos });
  });
});
