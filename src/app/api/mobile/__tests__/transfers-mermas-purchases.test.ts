import { Prisma } from '@/generated/prisma/client';
import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';
import { NextRequest } from 'next/server';

const { prismaMock } = vi.hoisted(() => {
  const prismaMock: any = {
    stockMoveLine: { findMany: vi.fn(async () => []) },
    transferencia: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    merma: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), delete: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
    compraProducto: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    producto: { findUnique: vi.fn(), findFirst: vi.fn(async () => ({ id: "p1" })) },
    almacen: { findFirst: vi.fn(async () => ({ almacenId: "a1" })) },
    puntoDeVenta: { findFirst: vi.fn(async () => ({ pvId: "pv1" })) },
    vendor: { findFirst: vi.fn() },
    stockUbicacion: { findUnique: vi.fn() },
    ajusteInventario: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  };
  prismaMock.$transaction = vi.fn((cb: any) => cb(prismaMock));
  return { prismaMock };
});

let currentTenantId: string | null = 'tenant-1';

vi.mock('@/lib/prisma', async () => {
  const actual = await vi.importActual('@/lib/prisma');
  return { ...actual, default: prismaMock, prisma: prismaMock };
});

vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn(async () => ({
    user: { userId: 'user-test', permissions: new Set(['inventario.transferencias.gestionar','inventario.mermas.registrar','inventario.mermas.eliminar']), tenantId: currentTenantId },
  })),
}));

vi.mock('@/lib/services/stock-ubicacion-service', () => ({
  upsertStockUbicacion: vi.fn(async (_tx, opts) => { if (opts.tipoUbicacion === "almacen") opts.onDetalleDelta?.("hoja-" + opts.ubicacionId, opts.delta); }),
}));

vi.mock('@/features/inventario/movimientos', async () => ({
  ...(await vi.importActual('@/features/inventario/movimientos')),
  registrarMovimiento: vi.fn(async () => undefined),
  revertirMovimientosDeOrigen: vi.fn(async () => undefined),
}));

vi.mock('@/lib/notificaciones-utils', () => ({
  notificarMerma: vi.fn(async () => undefined),
}));

vi.mock('@/features/contabilidad-formal/services/inventory-adjustment-posting-service', () => ({
  emitirReconocimientoMerma: vi.fn(async () => ({ estado: 'OMITIDO' })),
  emitirProduccionInventario: vi.fn(async () => ({ estado: 'OMITIDO' })),
  revertirMermaContableEnTransaccion: vi.fn(async () => undefined),
}));

import { GET as getTransfers } from '../transfers/route';
import { GET as getTransferById, DELETE as deleteTransfer } from '../transfers/[id]/route';
import { GET as getMermas, POST as createMerma } from '../mermas/route';
import { GET as getMermaById, DELETE as deleteMerma } from '../mermas/[id]/route';
import { GET as getPurchases, POST as createPurchase } from '../purchases/route';
import { GET as getPurchaseById, DELETE as deletePurchase } from '../purchases/[id]/route';
import { registrarMovimiento, revertirMovimientosDeOrigen } from '@/features/inventario/movimientos';
import { notificarMerma } from '@/lib/notificaciones-utils';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  prismaMock.ajusteInventario.create.mockResolvedValue({ id: 'aj-1', createdAt: new Date() });
  prismaMock.ajusteInventario.findMany.mockResolvedValue([]);
});

const transferRow = {
  transferenciaId: 't1',
  numeroTransferencia: 'TRF-2025-000001',
  productoId: 'p1',
  cantidad: 5,
  descripcion: 'Transfer',
  estado: 'COMPLETADA',
  createdAt: new Date('2025-01-01T00:00:00.000Z'),
  updatedAt: new Date('2025-01-02T00:00:00.000Z'),
  origenId: 'a1',
  destinoId: 'a2',
  puntoDeVentaOrigenId: null,
  puntoDeVentaDestinoId: null,
  producto: { id: 'p1', nombre: 'Prod', codigoInterno: 'C1' },
  origen: { almacenId: 'a1', nombre: 'Almacén 1' },
  destino: { almacenId: 'a2', nombre: 'Almacén 2' },
};

const mermaRow = {
  mermaId: 'm1',
  productoId: 'p1',
  cantidad: 2,
  motivo: 'Caducidad',
  createdAt: new Date('2025-01-01T00:00:00.000Z'),
  updatedAt: new Date('2025-01-02T00:00:00.000Z'),
  producto: { id: 'p1', nombre: 'Prod', codigoInterno: 'C1' },
};

const compraRow = {
  compraProductoId: 'c1',
  proveedorId: 'v1',
  productoId: 'p1',
  cantidad: 3,
  precioUnitario: 100,
  total: 300,
  descripcion: null,
  estado: 'PENDIENTE',
  createdAt: new Date('2025-01-01T00:00:00.000Z'),
  updatedAt: new Date('2025-01-02T00:00:00.000Z'),
  proveedor: { nombre: 'Vendor' },
  producto: { nombre: 'Prod', codigoInterno: 'C1' },
};

describe('Mobile API: transfers, mermas & purchases', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentTenantId = 'tenant-1';
    (prismaMock.almacen.findFirst as Mock).mockResolvedValue({ almacenId: 'a1' });
  });

  it('GET /api/mobile/transfers mapea filas a la forma móvil', async () => {
    (prismaMock.transferencia.findMany as Mock).mockResolvedValue([transferRow]);

    const response = await getTransfers(new NextRequest('http://localhost/api/mobile/transfers'));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({
      transferenciaId: 't1',
      numeroTransferencia: 'TRF-2025-000001',
      tipoTransferencia: 'Almacén → Almacén',
      origen: { almacenId: 'a1', nombre: 'Almacén 1' },
      destino: { almacenId: 'a2', nombre: 'Almacén 2' },
    });
  });

  it('GET /api/mobile/mermas mapea motivo y producto', async () => {
    (prismaMock.merma.findMany as Mock).mockResolvedValue([mermaRow]);

    const response = await getMermas(new NextRequest('http://localhost/api/mobile/mermas'));
    const data = await response.json();

    expect(data.items[0]).toMatchObject({
      mermaId: 'm1',
      motivo: 'Caducidad',
      cantidad: 2,
      producto: { id: 'p1', nombre: 'Prod' },
    });
  });

  it('GET /api/mobile/purchases mapea compraProductoId → compraId', async () => {
    (prismaMock.compraProducto.findMany as Mock).mockResolvedValue([compraRow]);

    const response = await getPurchases(new NextRequest('http://localhost/api/mobile/purchases'));
    const data = await response.json();

    expect(data.items[0]).toMatchObject({
      compraId: 'c1',
      proveedor: { nombre: 'Vendor' },
      producto: { nombre: 'Prod' },
      estado: 'PENDIENTE',
    });
  });

  it('GET /api/mobile/transfers/[id] devuelve 404 si no pertenece al tenant', async () => {
    (prismaMock.transferencia.findFirst as Mock).mockResolvedValue(null);

    const response = await getTransferById(new NextRequest('http://localhost/api/mobile/transfers/t1'), ctx('t1'));
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.code).toBe('NOT_FOUND');
  });

  it('POST /api/mobile/mermas crea y devuelve 201', async () => {
    (prismaMock.producto.findUnique as Mock).mockResolvedValue({ id: 'p1', tenantId: 'tenant-1', precioCosto: 50, almacenId: 'a1' });
    (prismaMock.stockUbicacion.findUnique as Mock).mockResolvedValue({ cantidadDisponible: 10, cantidad: 8 });
    (prismaMock.merma.create as Mock).mockResolvedValue(mermaRow);

    const request = new NextRequest('http://localhost/api/mobile/mermas', {
      method: 'POST',
      body: JSON.stringify({ productoId: 'p1', cantidad: 2, motivo: 'Caducidad' }),
    });
    const response = await createMerma(request);

    expect(response.status).toBe(201);
  });

  it('POST /api/mobile/mermas rechaza el almacén asignado si pertenece a otro tenant', async () => {
    (prismaMock.producto.findUnique as Mock).mockResolvedValue({
      id: 'p1', tenantId: 'tenant-1', precioCosto: 50, almacenId: 'a-foreign',
    });
    (prismaMock.almacen.findFirst as Mock).mockResolvedValue(null);

    const request = new NextRequest('http://localhost/api/mobile/mermas', {
      method: 'POST',
      body: JSON.stringify({ productoId: 'p1', cantidad: 2 }),
    });
    const response = await createMerma(request);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.code).toBe('NOT_FOUND');
    expect(prismaMock.stockUbicacion.findUnique).not.toHaveBeenCalled();
  });

  it('POST /api/mobile/mermas crea con trazabilidad completa (creadoPor, kardex, espejo) y notifica', async () => {
    (prismaMock.producto.findUnique as Mock).mockResolvedValue({ id: 'p1', tenantId: 'tenant-1', precioCosto: 50, almacenId: 'a1' });
    (prismaMock.stockUbicacion.findUnique as Mock).mockResolvedValue({ cantidadDisponible: 10, cantidad: 8 });
    (prismaMock.merma.create as Mock).mockResolvedValue(mermaRow);

    const request = new NextRequest('http://localhost/api/mobile/mermas', {
      method: 'POST',
      body: JSON.stringify({ productoId: 'p1', cantidad: 2, motivo: 'Producto dañado en recepción' }),
    });
    const response = await createMerma(request);
    const data = await response.json();

    expect(response.status).toBe(201);
    const createCall = (prismaMock.merma.create as Mock).mock.calls[0][0];
    expect(createCall.data).toMatchObject({
      productoId: 'p1',
      cantidad: 2,
      costoTotal: 100,
      tenantId: 'tenant-1',
      almacenId: 'a1',
      creadoPorId: 'user-test',
    });
    expect(registrarMovimiento).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: 'tenant-1',
        productoId: 'p1',
        tipoOrigen: 'MERMA',
        origenId: 'm1',
        cantidad: -2,
        costoUnitario: 50,
        secuencia: 'SALIDA-0-HOJA-0',
        creadoPorId: 'user-test',
      }),
    );
    expect(prismaMock.ajusteInventario.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          estado: 'APLICADO',
          origenMermaId: 'm1',
          diferencia: -2,
          creadoPorId: 'user-test',
        }),
      }),
    );
    expect(upsertStockUbicacion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productoId: 'p1', delta: -2 }),
    );
    expect(notificarMerma).toHaveBeenCalledWith('m1');
    expect(data.mermaId).toBe('m1');
  });

  it('POST /api/mobile/mermas rechaza stock insuficiente con 409', async () => {
    (prismaMock.producto.findUnique as Mock).mockResolvedValue({ id: 'p1', tenantId: 'tenant-1', precioCosto: 50, almacenId: 'a1' });
    (prismaMock.stockUbicacion.findUnique as Mock).mockResolvedValue({ cantidadDisponible: 1 });

    const request = new NextRequest('http://localhost/api/mobile/mermas', {
      method: 'POST',
      body: JSON.stringify({ productoId: 'p1', cantidad: 5, motivo: 'Caducidad' }),
    });
    const response = await createMerma(request);
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe('STOCK_INSUFICIENTE');
  });

  it('POST /api/mobile/mermas rechaza cantidades fraccionales con 400', async () => {
    (prismaMock.producto.findUnique as Mock).mockResolvedValue({ id: 'p1', tenantId: 'tenant-1', precioCosto: 50, almacenId: 'a1' });
    (prismaMock.stockUbicacion.findUnique as Mock).mockResolvedValue({ cantidadDisponible: 10, cantidad: 8 });

    const request = new NextRequest('http://localhost/api/mobile/mermas', {
      method: 'POST',
      body: JSON.stringify({ productoId: 'p1', cantidad: 1.5, motivo: 'Caducidad' }),
    });
    const response = await createMerma(request);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.merma.create).not.toHaveBeenCalled();
  });

  it('DELETE /api/mobile/mermas/[id] revierte kardex, anula el espejo y restaura stock', async () => {
    (prismaMock.merma.findFirst as Mock).mockResolvedValue({
      mermaId: 'm1',
      productoId: 'p1',
      cantidad: 2,
      almacenId: 'a1',
    });
    (prismaMock.ajusteInventario.updateMany as Mock).mockResolvedValue({ count: 1 });

    const response = await deleteMerma(new NextRequest('http://localhost/api/mobile/mermas/m1'), ctx('m1'));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ success: true, mermaId: 'm1' });
    expect(revertirMovimientosDeOrigen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId: 'tenant-1', tipoOrigen: 'MERMA', origenId: 'm1' }),
    );
    expect(prismaMock.ajusteInventario.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', origenMermaId: 'm1' },
        data: { estado: 'ANULADO' },
      }),
    );
    expect(prismaMock.merma.delete).toHaveBeenCalledWith({ where: { mermaId: 'm1' } });
    expect(upsertStockUbicacion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productoId: 'p1', modo: 'increment', delta: 2 }),
    );
  });

  it('POST /api/mobile/purchases crea con defaults y devuelve 201', async () => {
    (prismaMock.vendor.findFirst as Mock).mockResolvedValue({ vendorId: 'v1' });
    (prismaMock.producto.findFirst as Mock).mockResolvedValue({ id: 'p1' });
    (prismaMock.compraProducto.create as Mock).mockResolvedValue(compraRow);

    const request = new NextRequest('http://localhost/api/mobile/purchases', {
      method: 'POST',
      body: JSON.stringify({ proveedorId: 'v1', productoId: 'p1', cantidad: 3, precioUnitario: 100 }),
    });
    const response = await createPurchase(request);

    expect(response.status).toBe(201);
    expect(prismaMock.compraProducto.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ estado: 'PENDIENTE', total: 300, formaPago: 'EFECTIVO' }),
      select: expect.any(Object),
    });
  });

  it('compra legacy móvil conserva precio 100.50 y total 301.50 como números', async () => {
    prismaMock.vendor.findFirst.mockResolvedValue({ vendorId: 'v1' });
    prismaMock.producto.findFirst.mockResolvedValue({ id: 'p1' });
    prismaMock.compraProducto.create.mockResolvedValue({ ...compraRow, precioUnitario: new Prisma.Decimal(100.5), total: new Prisma.Decimal(301.5) });
    const response = await createPurchase(new NextRequest('http://localhost/api/mobile/purchases', {
      method: 'POST', body: JSON.stringify({ proveedorId: 'v1', productoId: 'p1', cantidad: 3, precioUnitario: 100.5 }),
    }));
    expect(response.status).toBe(201);
    expect(prismaMock.compraProducto.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ precioUnitario: 100.5, cantidad: 3, total: 301.5 }),
    }));
    expect(await response.json()).toMatchObject({ precioUnitario: 100.5, total: 301.5 });
  });

  it('DELETE /api/mobile/transfers/[id] cancela idempotentemente', async () => {
    (prismaMock.transferencia.findFirst as Mock).mockResolvedValue({
      transferenciaId: 't1',
      tenantId: 'tenant-1',
      estado: 'PENDIENTE',
      deletedAt: null,
    });
    (prismaMock.transferencia.updateMany as Mock).mockResolvedValue({ count: 1 });

    const response = await deleteTransfer(new NextRequest('http://localhost/api/mobile/transfers/t1'), ctx('t1'));

    expect(response.status).toBe(200);
  });

  it('DELETE /api/mobile/mermas/[id] sin almacén anula el espejo y no revierte kardex', async () => {
    (prismaMock.merma.findFirst as Mock).mockResolvedValue({
      mermaId: 'm1',
      productoId: 'p1',
      cantidad: 2,
      almacenId: null,
    });

    const response = await deleteMerma(new NextRequest('http://localhost/api/mobile/mermas/m1'), ctx('m1'));

    expect(response.status).toBe(200);
    expect(prismaMock.ajusteInventario.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', origenMermaId: 'm1' },
        data: { estado: 'ANULADO' },
      }),
    );
    expect(revertirMovimientosDeOrigen).not.toHaveBeenCalled();
    expect(prismaMock.merma.delete).toHaveBeenCalledWith({ where: { mermaId: 'm1' } });
  });

  it('DELETE /api/mobile/purchases/[id] soft-delete solo registro regular sin impacto', async () => {
    prismaMock.compraProducto.findFirst.mockResolvedValue({ compraProductoId: 'c1', tipoOperacion: 'REGULAR', gastoCompraId: null, cuentaPorPagarId: null });
    prismaMock.compraProducto.updateMany.mockResolvedValue({ count: 1 });
    const response = await deletePurchase(new NextRequest('http://localhost/api/mobile/purchases/c1'), ctx('c1'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, compraId: 'c1' });
    expect(prismaMock.compraProducto.updateMany).toHaveBeenCalledWith({
      where: { compraProductoId: 'c1', tenantId: 'tenant-1', deletedAt: null, tipoOperacion: { not: 'RESTOCK' }, gastoCompraId: null, cuentaPorPagarId: null },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it.each([
    { tipoOperacion: 'RESTOCK', gastoCompraId: null, cuentaPorPagarId: null },
    { tipoOperacion: 'RESTOCK', gastoCompraId: 'g1', cuentaPorPagarId: 'p1' },
    { tipoOperacion: 'REGULAR', gastoCompraId: 'g1', cuentaPorPagarId: null },
  ])('rechaza borrar compra con impacto sin lanzar reversión', async compra => {
    prismaMock.compraProducto.findFirst.mockResolvedValue({ compraProductoId: 'c1', ...compra });
    prismaMock.compraProducto.update.mockResolvedValue({});
    const response = await deletePurchase(new NextRequest('http://localhost/api/mobile/purchases/c1'), ctx('c1'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: compra.tipoOperacion === 'RESTOCK' ? 'HAS_INVENTORY_IMPACT' : 'HAS_IMPACT' });
    expect(prismaMock.compraProducto.update).not.toHaveBeenCalled();
    expect(prismaMock.compraProducto.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza borrado si cambia el alcance o impacto entre la lectura y el CAS', async () => {
    prismaMock.compraProducto.findFirst.mockResolvedValue({ compraProductoId: 'c1', tipoOperacion: 'REGULAR', gastoCompraId: null, cuentaPorPagarId: null });
    prismaMock.compraProducto.updateMany.mockResolvedValue({ count: 0 });
    const response = await deletePurchase(new NextRequest('http://localhost/api/mobile/purchases/c1'), ctx('c1'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'CONFLICT' });
  });
});
