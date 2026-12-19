import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectActionSuccess } from '@/test/action-response';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

assertDisposableDatabase(process.env);

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/db/base-prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma');
  const databaseUrl = new URL(process.env.DATABASE_URL!);
  databaseUrl.searchParams.set('connection_limit', '4');
  return { basePrisma: new PrismaClient({ datasourceUrl: databaseUrl.toString() }) };
});

const prefix = `restock-race-${crypto.randomUUID()}`;
let prisma!: typeof import('@/lib/prisma').prisma;
let observer!: InstanceType<typeof import('@/generated/prisma').PrismaClient>;
let lockHolder!: InstanceType<typeof import('@/generated/prisma').PrismaClient>;
let restockProductoAction!: typeof import('@/features/productos/actions').restockProductoAction;
let tenantId = '';
let productoId = '';
let almacenId = '';
let stockId = '';
let actorUserId = '';
let originalPeriodGuardEnabled: string | undefined;

function currentUser(): AuthenticatedUser {
  return {
    userId: actorUserId,
    name: 'Restock integration actor',
    email: `${prefix}@test.local`,
    role: 'admin',
    isActive: true,
    tenantId,
    tenantRole: 'manager',
    permissions: new Set(['inventario.productos.restock']),
    planFeatures: { 'cuentas-pagar': true },
  };
}

describe('restock concurrente — PostgreSQL', { timeout: 90_000 }, () => {
  beforeAll(async () => {
    originalPeriodGuardEnabled = process.env.PERIODO_GUARD_ENABLED;
    process.env.PERIODO_GUARD_ENABLED = 'false';
    const [{ prisma: scopedPrisma }, actionModule, { PrismaClient }] = await Promise.all([
      import('@/lib/prisma'),
      import('@/features/productos/actions'),
      import('@/generated/prisma'),
    ]);
    prisma = scopedPrisma;
    restockProductoAction = actionModule.restockProductoAction;
    observer = new PrismaClient({
      datasourceUrl: `${process.env.DATABASE_URL}?connection_limit=1`,
    });
    lockHolder = new PrismaClient({
      datasourceUrl: `${process.env.DATABASE_URL}?connection_limit=1`,
    });

    const identity = await prisma.$queryRaw<Array<{
      databaseName: string;
      roleName: string;
      serverPort: number;
    }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName",
        inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity[0], process.env);

    const tenant = await prisma.tenant.create({
      data: { nombre: prefix, slug: prefix },
    });
    tenantId = tenant.tenantId;
    const actor = await prisma.user.create({
      data: {
        name: 'Restock integration actor',
        email: `${prefix}@test.local`,
        password: 'integration-only-placeholder',
      },
    });
    actorUserId = actor.userId;
    const [categoria, almacen, vendor] = await Promise.all([
      prisma.categoria.create({ data: { nombre: prefix, tenantId } }),
      prisma.almacen.create({ data: { nombre: prefix, tenantId } }),
      prisma.vendor.create({ data: { nombre: prefix, tenantId } }),
    ]);
    almacenId = almacen.almacenId;
    const producto = await prisma.producto.create({
      data: {
        nombre: prefix,
        precioCosto: 100,
        precioVenta: 150,
        stock: 100,
        stockMinimo: 0,
        categoriaId: categoria.catId,
        vendorId: vendor.vendorId,
        almacenId,
        tenantId,
      },
    });
    productoId = producto.id;
    const stock = await prisma.stockUbicacion.create({
      data: {
        tenantId,
        productoId,
        tipoUbicacion: 'almacen',
        ubicacionId: almacenId,
        cantidad: 100,
        cantidadDisponible: 100,
      },
    });
    stockId = stock.id;
    await prisma.stockMoveLine.create({
      data: {
        tenantId,
        productoTenantId: tenantId,
        productoId,
        tipoOrigen: 'INVENTARIO_INICIAL',
        origenId: `opening-${prefix}`,
        tipoUbicacion: 'almacen',
        ubicacionId: almacenId,
        cantidad: 100,
        costoUnitario: 100,
        costoTotal: 10_000,
        creadoPorId: actorUserId,
      },
    });
    vi.mocked(getCurrentUser).mockImplementation(async () => currentUser());
  });

  afterAll(async () => {
    // Las filas de kardex y auditoría son inmutables; se conservan en esta BD
    // desechable y se eliminan al recrearla, nunca mediante DELETE/TRUNCATE.
    if (originalPeriodGuardEnabled === undefined) {
      delete process.env.PERIODO_GUARD_ENABLED;
    } else {
      process.env.PERIODO_GUARD_ENABLED = originalPeriodGuardEnabled;
    }
    await Promise.all([
      lockHolder?.$disconnect(),
      observer?.$disconnect(),
      prisma?.$disconnect(),
    ]);
  });

  it('conserva ambas entradas, auditoría y kardex tras partir de 100 unidades', async () => {
    let releaseLock!: () => void;
    let acquiredLock!: () => void;
    const lockReleased = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const lockAcquired = new Promise<void>((resolve) => {
      acquiredLock = resolve;
    });
    let holderPid = 0;

    const heldTransaction = lockHolder.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Producto" WHERE "id" = ${productoId} FOR UPDATE`;
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid
      `;
      holderPid = backend.pid;
      acquiredLock();
      await lockReleased;
    }, { timeout: 30_000 });

    await lockAcquired;
    const request20 = restockProductoAction({
      productoId,
      cantidad: 20,
      formaPago: 'PAGO_PARCIAL',
      estado: 'PENDIENTE',
    });
    const request30 = restockProductoAction({
      productoId,
      cantidad: 30,
      formaPago: 'PAGO_PARCIAL',
      estado: 'PENDIENTE',
    });

    let waiters: Array<{ pid: number; waitEventType: string | null; query: string }> = [];
    try {
      await vi.waitFor(async () => {
        waiters = await observer.$queryRaw<Array<{
          pid: number;
          waitEventType: string | null;
          query: string;
        }>>`
          SELECT pid, wait_event_type AS "waitEventType", query
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> ${holderPid}
        `;
        expect(waiters.filter((row) => row.waitEventType === 'Lock')).toHaveLength(2);
      }, { timeout: 5_000, interval: 20 });
    } catch (error) {
      releaseLock();
      const settled = await Promise.allSettled([request20, request30]);
      await heldTransaction;
      throw new Error(
        `${String(error)}; PostgreSQL waiters=${JSON.stringify(waiters)}; `
        + `restock results=${JSON.stringify(settled)}`,
      );
    }
    releaseLock();

    const [result20, result30] = await Promise.all([request20, request30]);
    await heldTransaction;
    expect(result20.success, JSON.stringify(result20)).toBe(true);
    expect(result30.success, JSON.stringify(result30)).toBe(true);
    const gasto20 = expectActionSuccess(result20).data!.gastoCompra;
    const gasto30 = expectActionSuccess(result30).data!.gastoCompra;

    const productoFinal = await prisma.producto.findUniqueOrThrow({
      where: { id: productoId },
      select: { stock: true },
    });
    const stockFinal = await prisma.stockUbicacion.findUniqueOrThrow({
      where: { id: stockId },
      select: { cantidad: true, cantidadDisponible: true },
    });
    expect(productoFinal.stock).toBe(150);
    expect(stockFinal).toEqual({ cantidad: 150, cantidadDisponible: 150 });

    const auditRows = await prisma.$queryRaw<Array<{
      operacion: string;
      cantidadAntes: number;
      cantidadDespues: number;
      transaccion: string;
    }>>`
      SELECT "operacion", "cantidadAntes", "cantidadDespues", "transaccion"
      FROM "auditoria_escrituras_inventario"
      WHERE "tenantId" = ${tenantId} AND "stockId" = ${stockId}
        AND "operacion" = 'UPDATE'
      ORDER BY "secuencia"
    `;
    expect(auditRows).toHaveLength(2);
    expect(auditRows.map(({ cantidadAntes, cantidadDespues }) => [
      cantidadAntes,
      cantidadDespues,
    ])).toEqual(expect.arrayContaining([
      expect.arrayContaining([100]),
      expect.arrayContaining([150]),
    ]));
    expect(auditRows[0].cantidadDespues).toBe(auditRows[1].cantidadAntes);
    expect(auditRows.map((row) => row.cantidadDespues - row.cantidadAntes).sort())
      .toEqual([20, 30]);

    const moves = await prisma.stockMoveLine.findMany({
      where: { tenantId, productoId },
      orderBy: [{ createdAt: 'asc' }, { cantidad: 'asc' }],
      select: {
        id: true,
        tipoOrigen: true,
        origenId: true,
        cantidad: true,
        costoUnitario: true,
      },
    });
    expect(moves).toHaveLength(3);
    expect(moves.reduce((total, move) => total + move.cantidad, 0)).toBe(150);
    expect(moves).toEqual(expect.arrayContaining([
      {
        id: expect.any(String),
        tipoOrigen: 'INVENTARIO_INICIAL',
        origenId: `opening-${prefix}`,
        cantidad: 100,
        costoUnitario: 100,
      },
      {
        id: expect.any(String),
        tipoOrigen: 'COMPRA',
        origenId: gasto20.gastoCompraId,
        cantidad: 20,
        costoUnitario: 100,
      },
      {
        id: expect.any(String),
        tipoOrigen: 'COMPRA',
        origenId: gasto30.gastoCompraId,
        cantidad: 30,
        costoUnitario: 100,
      },
    ]));

    const movementAudit = await prisma.$queryRaw<Array<{
      movimientoId: string;
      transaccion: string;
      cantidad: number;
    }>>`
      SELECT "movimientoId", "transaccion", "cantidad"
      FROM "auditoria_movimientos_inventario"
      WHERE "tenantId" = ${tenantId} AND "productoId" = ${productoId}
      ORDER BY "cantidad"
    `;
    expect(movementAudit).toHaveLength(3);
    const restockMovementAudit = movementAudit.filter((audit) =>
      moves.some((move) => move.id === audit.movimientoId && move.tipoOrigen === 'COMPRA'),
    );
    expect(restockMovementAudit).toHaveLength(2);
    expect(restockMovementAudit.map((audit) => ({
      movimientoId: audit.movimientoId,
      cantidad: audit.cantidad,
    }))).toEqual([
      {
        movimientoId: expect.stringMatching(/^.+$/),
        cantidad: 20,
      },
      {
        movimientoId: expect.stringMatching(/^.+$/),
        cantidad: 30,
      },
    ]);
    expect(new Set(restockMovementAudit.map((audit) => audit.transaccion))).toEqual(
      new Set(auditRows.map((audit) => audit.transaccion)),
    );
  });

  it('conserva el costo ponderado de dos reposiciones concurrentes con costos distintos', async () => {
    const original = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
    const product = await prisma.producto.create({
      data: {
        nombre: `${prefix}-costos`,
        precioCosto: 100,
        precioVenta: 150,
        stock: 100,
        stockMinimo: 0,
        categoriaId: original.categoriaId,
        vendorId: original.vendorId,
        almacenId,
        tenantId,
      },
    });
    await prisma.stockUbicacion.create({
      data: {
        tenantId,
        productoId: product.id,
        tipoUbicacion: 'almacen',
        ubicacionId: almacenId,
        cantidad: 100,
        cantidadDisponible: 100,
      },
    });

    let releaseLock!: () => void;
    let acquiredLock!: () => void;
    const lockReleased = new Promise<void>((resolve) => { releaseLock = resolve; });
    const lockAcquired = new Promise<void>((resolve) => { acquiredLock = resolve; });
    let holderPid = 0;
    const heldTransaction = lockHolder.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Producto" WHERE "id" = ${product.id} FOR UPDATE`;
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid
      `;
      holderPid = backend.pid;
      acquiredLock();
      await lockReleased;
    }, { timeout: 30_000 });

    await lockAcquired;
    const requests = [200, 280].map((precioCosto) => restockProductoAction({
      productoId: product.id,
      cantidad: 20,
      precioCosto,
      formaPago: 'PAGO_PARCIAL',
      estado: 'PENDIENTE',
    }));
    try {
      await vi.waitFor(async () => {
        const waiters = await observer.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> ${holderPid}
            AND wait_event_type = 'Lock'
        `;
        expect(waiters).toHaveLength(2);
      }, { timeout: 5_000, interval: 20 });
    } finally {
      releaseLock();
    }
    const results = await Promise.all(requests);
    await heldTransaction;
    for (const result of results) {
      expect(result.success, JSON.stringify(result)).toBe(true);
    }

    const finalProduct = await prisma.producto.findUniqueOrThrow({
      where: { id: product.id },
      select: { stock: true, precioCosto: true },
    });
    expect(finalProduct.stock).toBe(140);
    expect(finalProduct.precioCosto).toBe(140);
  });

  it('conserva centavos en el promedio, historial y siguiente compra sin precio', async () => {
    const original = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
    const { id } = await prisma.producto.create({
      data: {
        nombre: `${prefix}-precision`, precioCosto: 100, precioVenta: 150, stock: 1,
        stockMinimo: 0, categoriaId: original.categoriaId, vendorId: original.vendorId,
        almacenId, tenantId,
      },
    });
    await prisma.stockUbicacion.create({
      data: { tenantId, productoId: id, tipoUbicacion: 'almacen', ubicacionId: almacenId,
        cantidad: 1, cantidadDisponible: 1 },
    });
    const input = { productoId: id, cantidad: 1, formaPago: 'PAGO_PARCIAL',
      estado: 'PENDIENTE', tipoRestock: 'sumar_stock' } as const;
    expectActionSuccess(await restockProductoAction({ ...input, precioCosto: 101 }));
    expect((await prisma.producto.findUniqueOrThrow({ where: { id } })).precioCosto).toBe(100.5);
    expect(await prisma.productoCostHistory.findFirst({ where: { productoId: id } }))
      .toMatchObject({ oldPrecioCosto: 100, newPrecioCosto: 100.5 });
    const { gastoCompra } = expectActionSuccess(await restockProductoAction({
      ...input, cantidad: 3,
    })).data;
    expect(gastoCompra.total).toBe(301.5);
    expect(await prisma.stockMoveLine.findFirst({
      where: { tenantId, origenId: gastoCompra.gastoCompraId },
    })).toMatchObject({ costoUnitario: 100.5, costoTotal: 301.5 });
    expect(await prisma.compraProducto.findUnique({
      where: { gastoCompraId: gastoCompra.gastoCompraId },
    })).toMatchObject({ precioUnitario: 100.5, total: 301.5 });
    const next = expectActionSuccess(await restockProductoAction({
      ...input, cantidad: 5, precioCosto: 100.51,
    })).data;
    expect(next.producto.precioCosto).toBe(100.51);
  });

  it('revierte el débito y la conciliación si falla el registro contable', async () => {
    const posting = await import('@/features/contabilidad-formal/services/settlement-posting-service');
    const { cuentaId } = await prisma.cuentaBancaria.create({
      data: { tenantId, nombreBanco: prefix, numeroCuenta: prefix, tipoCuenta: 'BANCO', saldo: 5000 },
    });
    await prisma.tipoPago.create({ data: { tenantId, nombre: prefix, cuentaDefecto: cuentaId } });
    const where = { tenantId, productoId };
    const snapshot = async () => Promise.all([
      prisma.producto.findUniqueOrThrow({ where: { id: productoId } }),
      prisma.stockUbicacion.findMany({ where }),
      prisma.gastoCompra.count({ where }), prisma.compraProducto.count({ where }),
      prisma.stockMoveLine.count({ where }), prisma.productoCostHistory.count({ where: { productoId } }),
      prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } }),
      prisma.reconciliacionGasto.count({ where: { tenantId, cuentaId } }),
    ]);
    const before = await snapshot();
    const idempotencyKey = crypto.randomUUID();
    let saldo: number | undefined;
    let conciliaciones = 0;
    const spy = vi.spyOn(posting, 'emitirEventoLiquidacion').mockImplementationOnce(async (tx) => {
      const db = tx as import('@/generated/prisma').Prisma.TransactionClient;
      saldo = (await db.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId } })).saldo;
      conciliaciones = await db.reconciliacionGasto.count({ where: { tenantId, cuentaId } });
      throw new Error('Fallo contable simulado después del débito');
    });
    try {
      const result = await restockProductoAction({
        productoId, cantidad: 2, precioCosto: 200, tipoRestock: 'sumar_stock',
        formaPago: 'PAGO_COMPLETO', estado: 'PAGADA', cuentaId, idempotencyKey,
      });
      expect(saldo, JSON.stringify(result)).toBe(4600);
      expect(conciliaciones).toBe(1);
      expect(result.success).toBe(false);
      expect(await snapshot()).toEqual(before);
      expect(await prisma.restockIdempotencia.count({ where: { tenantId, idempotencyKey } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('revierte stock, costo, documentos y kardex cuando falla el pago', async () => {
    const original = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
    const product = await prisma.producto.create({
      data: {
        nombre: `${prefix}-rollback`,
        precioCosto: 100,
        precioVenta: 150,
        stock: 100,
        stockMinimo: 0,
        categoriaId: original.categoriaId,
        vendorId: original.vendorId,
        almacenId,
        tenantId,
      },
    });
    const location = await prisma.stockUbicacion.create({
      data: {
        tenantId,
        productoId: product.id,
        tipoUbicacion: 'almacen',
        ubicacionId: almacenId,
        cantidad: 100,
        cantidadDisponible: 100,
      },
    });

    const result = await restockProductoAction({
      productoId: product.id,
      cantidad: 20,
      precioCosto: 200,
      formaPago: 'PAGO_COMPLETO',
      estado: 'PAGADA',
      cuentaId: `missing-${crypto.randomUUID()}`,
    });

    expect(result).toMatchObject({ success: false, error: { code: 'INACTIVE_ACCOUNT' } });
    expect(await prisma.producto.findUniqueOrThrow({
      where: { id: product.id },
      select: { stock: true, precioCosto: true },
    })).toEqual({ stock: 100, precioCosto: 100 });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({
      where: { id: location.id },
      select: { cantidad: true, cantidadDisponible: true },
    })).toEqual({ cantidad: 100, cantidadDisponible: 100 });
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: product.id } })).toBe(0);
    expect(await prisma.compraProducto.count({ where: { tenantId, productoId: product.id } })).toBe(0);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: product.id } })).toBe(0);
  });

  it('reproduce el resultado sin duplicar efectos cuando se reintenta con la misma clave', async () => {
    const original = await prisma.producto.findUniqueOrThrow({ where: { id: productoId } });
    const product = await prisma.producto.create({
      data: {
        nombre: `${prefix}-idempotencia`,
        precioCosto: 100,
        precioVenta: 150,
        stock: 100,
        stockMinimo: 0,
        categoriaId: original.categoriaId,
        vendorId: original.vendorId,
        almacenId,
        tenantId,
      },
    });
    await prisma.stockUbicacion.create({
      data: {
        tenantId,
        productoId: product.id,
        tipoUbicacion: 'almacen',
        ubicacionId: almacenId,
        cantidad: 100,
        cantidadDisponible: 100,
      },
    });
    const input = {
      productoId: product.id,
      cantidad: 20,
      formaPago: 'PAGO_PARCIAL' as const,
      estado: 'PENDIENTE' as const,
      idempotencyKey: `restock-${crypto.randomUUID()}`,
    };

    const first = await restockProductoAction(input);
    const retry = await restockProductoAction(input);
    const firstData = expectActionSuccess(first).data;
    const retryData = expectActionSuccess(retry).data;

    expect(retryData).toEqual(JSON.parse(JSON.stringify(firstData)));
    expect(retryData.gastoCompra.gastoCompraId).toBe(firstData.gastoCompra.gastoCompraId);
    expect((await prisma.producto.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(120);
    expect(await prisma.gastoCompra.count({ where: { tenantId, productoId: product.id } })).toBe(1);
    expect(await prisma.compraProducto.count({ where: { tenantId, productoId: product.id } })).toBe(1);
    expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId: product.id } })).toBe(1);
  });

  it('rechaza reutilizar la clave con un payload diferente', async () => {
    const key = `restock-${crypto.randomUUID()}`;
    const baseInput = {
      productoId,
      cantidad: 1,
      formaPago: 'PAGO_PARCIAL' as const,
      estado: 'PENDIENTE' as const,
      idempotencyKey: key,
    };
    const first = await restockProductoAction(baseInput);
    expect(first.success).toBe(true);

    const conflict = await restockProductoAction({ ...baseInput, cantidad: 2 });

    expect(conflict).toMatchObject({
      success: false,
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
  });

  it('serializa reintentos concurrentes con la misma clave', async () => {
    const key = `restock-${crypto.randomUUID()}`;
    const input = {
      productoId,
      cantidad: 3,
      descripcion: `${prefix}-concurrent-idempotent`,
      formaPago: 'PAGO_PARCIAL' as const,
      estado: 'PENDIENTE' as const,
      idempotencyKey: key,
    };

    const [first, retry] = await Promise.all([
      restockProductoAction(input),
      restockProductoAction(input),
    ]);
    const firstData = expectActionSuccess(first).data;
    const retryData = expectActionSuccess(retry).data;

    expect(retryData.gastoCompra.gastoCompraId).toBe(firstData.gastoCompra.gastoCompraId);
    expect(await prisma.gastoCompra.count({
      where: { tenantId, productoId, descripcion: `${prefix}-concurrent-idempotent` },
    })).toBe(1);
  });

  it('aísla la misma clave entre empresas', async () => {
    const otherTenant = await prisma.tenant.create({
      data: { nombre: `${prefix}-other`, slug: `${prefix}-other` },
    });
    const [category, warehouse, vendor] = await Promise.all([
      prisma.categoria.create({ data: { nombre: `${prefix}-other`, tenantId: otherTenant.tenantId } }),
      prisma.almacen.create({ data: { nombre: `${prefix}-other`, tenantId: otherTenant.tenantId } }),
      prisma.vendor.create({ data: { nombre: `${prefix}-other`, tenantId: otherTenant.tenantId } }),
    ]);
    const otherProduct = await prisma.producto.create({
      data: {
        nombre: `${prefix}-other`,
        precioCosto: 100,
        precioVenta: 150,
        stock: 10,
        stockMinimo: 0,
        categoriaId: category.catId,
        vendorId: vendor.vendorId,
        almacenId: warehouse.almacenId,
        tenantId: otherTenant.tenantId,
      },
    });
    await prisma.stockUbicacion.create({
      data: {
        tenantId: otherTenant.tenantId,
        productoId: otherProduct.id,
        tipoUbicacion: 'almacen',
        ubicacionId: warehouse.almacenId,
        cantidad: 10,
        cantidadDisponible: 10,
      },
    });
    const idempotencyKey = `restock-${crypto.randomUUID()}`;
    const input = {
      productoId,
      cantidad: 1,
      formaPago: 'PAGO_PARCIAL' as const,
      estado: 'PENDIENTE' as const,
      idempotencyKey,
    };

    const first = await restockProductoAction(input);
    const originalTenantId = tenantId;
    tenantId = otherTenant.tenantId;
    try {
      const otherTenantResult = await restockProductoAction({
        ...input,
        productoId: otherProduct.id,
      });
      expect(otherTenantResult.success).toBe(true);
    } finally {
      tenantId = originalTenantId;
    }
    expect(first.success).toBe(true);
    expect(await prisma.restockIdempotencia.count({
      where: { idempotencyKey },
    })).toBe(2);
  });
});
