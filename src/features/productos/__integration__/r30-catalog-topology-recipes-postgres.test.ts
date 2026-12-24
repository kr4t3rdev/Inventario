import { beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { getProductoByIdAction, createProductoAction, updateProductoAction } from '../actions-crud';
import { createPlantillaVariantesAction } from '../actions-variantes';
import { createUbicacionAction, updateUbicacionAction } from '@/features/inventario/actions-ubicaciones';
import { setIngredientesRecetaProduccionAction } from '@/features/produccion/actions';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const name = () => 'r30-' + crypto.randomUUID();
let tenantId = '', categoriaId = '', warehouseA = '', warehouseB = '';
let user: AuthenticatedUser;
const location = (almacenId = warehouseA) => prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: name(), tipo: 'HOJA' } });
const product = (stock = 0) => prisma.producto.create({ data: {
  tenantId, categoriaId, almacenId: warehouseA, nombre: name(), precioCosto: 10, precioVenta: 20, stock,
} });
const stockAt = async (productoId: string, almacenId: string, cantidad: number, hoja?: string) => {
  await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, cantidad, cantidadDisponible: cantidad } });
  const leaf = hoja ?? (await location(almacenId)).id;
  await prisma.stockUbicacionDetalle.create({ data: { tenantId, productoId, almacenId, ubicacionHijaId: leaf, cantidad, cantidadDisponible: cantidad } });
};
const quantityAt = async (productoId: string, almacenId: string) =>
  (await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: almacenId, tipoUbicacion: 'almacen' } })).cantidad;
const recipe = () => prisma.receta.create({ data: { tenantId, recetaId: name(), nombre: name(), rendimiento: 1, updatedAt: new Date() } });

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: name(), slug: name() } })).tenantId;
  categoriaId = (await prisma.categoria.create({ data: { tenantId, nombre: name() } })).catId;
  warehouseA = (await prisma.almacen.create({ data: { tenantId, nombre: name() } })).almacenId;
  warehouseB = (await prisma.almacen.create({ data: { tenantId, nombre: name() } })).almacenId;
  const actor = await prisma.user.create({ data: { name: name(), email: name() + '@test.invalid', password: 'synthetic-only' } });
  user = { userId: actor.userId, name: actor.name, email: actor.email, tenantId, tenantRole: 'manager', role: 'regularUser',
    isActive: true, planFeatures: { productos: true, variantes: true, produccion: true, 'ubicaciones-avanzadas': true } };
  await prisma.tenantLicense.create({ data: { tenantId, maxProductos: 1000, maxAlmacenes: 20, expiracion: new Date(Date.now() + 86400000), activa: true } });
  vi.mocked(getCurrentUser).mockImplementation(async () => user);
});

describe('R30 catalog, inventory topology and recipe business rules', () => {
  it('216 catalog metadata edit preserves multi-location physical stock', async () => {
    const p = await product(4);
    await stockAt(p.id, warehouseA, 4);
    await stockAt(p.id, warehouseB, 6);
    const snapshot = await getProductoByIdAction(p.id);
    expect(snapshot.success).toBe(true);
    if (!snapshot.success) throw new Error('catalog fixture failed');
    expect(snapshot.data?.stock).toBe(10);
    expect((await updateProductoAction({ id: p.id, nombre: name(), stock: snapshot.data!.stock, almacenId: warehouseA })).success).toBe(true);
    expect(await quantityAt(p.id, warehouseA)).toBe(4);
    expect(await quantityAt(p.id, warehouseB)).toBe(6);
  });
  it('216 old catalog snapshot does not overwrite a later inventory quantity', async () => {
    const p = await product(5), leaf = await location();
    await stockAt(p.id, warehouseA, 5, leaf.id);
    const snapshot = await getProductoByIdAction(p.id);
    expect(snapshot.success).toBe(true);
    if (!snapshot.success) throw new Error('catalog fixture failed');
    // Test fixture advances the physical balance to represent an independently completed inventory operation.
    await prisma.$transaction(async tx => {
      await tx.producto.update({ where: { id: p.id }, data: { stock: 4 } });
      await tx.stockUbicacion.updateMany({ where: { tenantId, productoId: p.id }, data: { cantidad: 4, cantidadDisponible: 4 } });
      await tx.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId: p.id }, data: { cantidad: 4, cantidadDisponible: 4 } });
    });
    await updateProductoAction({ id: p.id, nombre: name(), stock: snapshot.data!.stock, almacenId: warehouseA });
    expect(await quantityAt(p.id, warehouseA)).toBe(4);
  });
  it('217 positive catalog creation requires explicit documented inventory origin', async () => {
    const nombre = name();
    const result = await createProductoAction({ nombre, precioCosto: 10, precioVenta: 20, stock: 3, categoriaId, almacenId: warehouseA });
    expect(result.success).toBe(false);
    expect(await prisma.producto.count({ where: { tenantId, nombre } })).toBe(0);
  });
  it('217 positive variant creation does not create undocumented inventory', async () => {
    const nombrePlantilla = name();
    const result = await createPlantillaVariantesAction({ nombrePlantilla, nombreProducto: name(), skuPrefijo: name(),
      atributos: [{ nombre: 'Size', valores: ['S', 'M'] }], precioCosto: 10, precioVenta: 20,
      stockInicial: 3, categoriaId, almacenId: warehouseA });
    expect(result.success).toBe(false);
    expect(await prisma.productoPlantilla.count({ where: { tenantId, nombre: nombrePlantilla } })).toBe(0);
  });
  it('217 normal and variant zero-stock catalog creation stays available', async () => {
    const nombre = name();
    const result = await createProductoAction({ nombre, precioCosto: 10, precioVenta: 20, stock: 0, categoriaId, almacenId: warehouseA });
    expect(result.success).toBe(true);
    expect((await prisma.producto.findFirstOrThrow({ where: { tenantId, nombre } })).stock).toBe(0);
    const nombrePlantilla = name();
    const variants = await createPlantillaVariantesAction({ nombrePlantilla, nombreProducto: name(), skuPrefijo: name(),
      atributos: [{ nombre: 'Size', valores: ['S', 'M'] }], precioCosto: 10, precioVenta: 20,
      stockInicial: 0, categoriaId, almacenId: warehouseA });
    expect(variants.success).toBe(true);
    const template = await prisma.productoPlantilla.findFirstOrThrow({ where: { tenantId, nombre: nombrePlantilla }, include: { productos: true } });
    expect(template.productos.map(p => p.stock)).toEqual([0, 0]);
  });
  it('218 adding a child cannot orphan stock assigned to a leaf', async () => {
    const leaf = await location(), p = await product(4);
    await stockAt(p.id, warehouseA, 4, leaf.id);
    const result = await createUbicacionAction({ almacenId: warehouseA, parentId: leaf.id, nombre: name(), tipo: 'HOJA' });
    expect(result.success).toBe(false);
    expect(await prisma.ubicacion.count({ where: { tenantId, parentId: leaf.id } })).toBe(0);
  });
  it('219 concurrent ordinary hierarchy edits preserve an acyclic graph', async () => {
    const a = await location(), b = await location();
    let results: Array<ReturnType<typeof updateUbicacionAction>> = [];
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Ubicacion" WHERE id IN (${a.id}, ${b.id}) FOR UPDATE`;
      results = [updateUbicacionAction({ id: a.id, parentId: b.id }), updateUbicacionAction({ id: b.id, parentId: a.id })];
      await vi.waitFor(async () => {
        const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND (query LIKE '%Ubicacion%' OR query LIKE '%pg_advisory_xact_lock%')
        `;
        expect(Number(r.n)).toBeGreaterThanOrEqual(2);
      }, { timeout: 4000, interval: 25 });
    }, { timeout: 15000 });
    const outcomes = await Promise.all(results);
    expect(outcomes.filter(r => r.success)).toHaveLength(1);
    const rows = await prisma.ubicacion.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(rows.filter(r => r.parentId === null)).toHaveLength(1);
  });
  it('220 failed web recipe replacement retains prior ingredients', async () => {
    const p = await product(), r = await recipe();
    await prisma.recetaIngrediente.create({ data: { id: name(), tenantId, recetaId: r.recetaId, productoId: p.id, cantidad: 2, updatedAt: new Date() } });
    const result = await setIngredientesRecetaProduccionAction({ recetaId: r.recetaId, ingredientes: [
      { productoId: name(), cantidad: 1, unidad: 'kg', desperdicio: 0 },
    ] });
    expect(result.success).toBe(false);
    expect(await prisma.recetaIngrediente.findMany({ where: { recetaId: r.recetaId }, select: { productoId: true, cantidad: true } })).toEqual([{ productoId: p.id, cantidad: 2 }]);
  });
});
