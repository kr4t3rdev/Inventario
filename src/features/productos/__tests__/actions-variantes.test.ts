import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const user = {
    userId: 'user-1',
    name: 'Usuario',
    email: 'user@example.com',
    role: 'admin',
    tenantId: 'tenant-a',
    tenantRole: 'manager',
    isActive: true,
    planFeatures: { variantes: true, productos: true, 'listas-precios': true },
  };
  const transaction = {
    productoPlantilla: {
      create: vi.fn().mockResolvedValue({ id: 'template-1', tenantId: 'tenant-a' }),
    },
    producto: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: `product-${String(data.sku)}`,
        nombre: data.nombre,
        sku: data.sku,
        atributoJson: data.atributoJson,
        precioCosto: data.precioCosto,
        precioVenta: data.precioVenta,
        stock: data.stock,
        almacenId: data.almacenId,
      })),
    },
    stockUbicacion: { upsert: vi.fn() },
  };
  const prisma = {
    productoPlantilla: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn(), delete: vi.fn() },
    producto: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    categoria: { findFirst: vi.fn().mockResolvedValue({ catId: 'category-1' }) },
    almacen: { findFirst: vi.fn().mockResolvedValue({ almacenId: 'warehouse-1' }) },
    unidad: { findFirst: vi.fn().mockResolvedValue({ unidadId: 'unit-1' }) },
    vendor: { findFirst: vi.fn().mockResolvedValue({ vendorId: 'vendor-1' }) },
    puntoDeVenta: { findFirst: vi.fn().mockResolvedValue({ pvId: 'pos-1' }) },
    listaPrecio: { count: vi.fn().mockResolvedValue(1) },
    $transaction: vi.fn(async (callback: (tx: typeof transaction) => unknown) => callback(transaction)),
  };
  const userWithFeature = { current: user };
  return { prisma, transaction, userWithFeature };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }));
vi.mock('@/lib/server-actions', () => ({
  ActionError: class ActionError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
  withAction: (action: (input: unknown, user: unknown) => unknown) =>
    (input: unknown) => action(input, mocks.userWithFeature.current),
}));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireTenant: (user: { tenantId?: string }) => {
    if (!user.tenantId) throw new Error('tenant required');
    return user.tenantId;
  },
  requireFeature: (user: { planFeatures?: Record<string, boolean> }, key: string) => {
    if (!user.planFeatures?.[key]) throw new Error(`feature ${key} required`);
  },
  requirePermission: vi.fn(),
  validateTenantLimit: vi.fn(),
}));
vi.mock('@/lib/services/stock-ubicacion-service', () => ({
  upsertStockUbicacion: vi.fn(),
}));
vi.mock('@/lib/services/stock-ubicacion-queries', () => ({
  getStockTotalProductosBatch: vi.fn().mockResolvedValue(new Map()),
}));

import {
  createPlantillaVariantesAction,
  deleteProductoPlantillaAction,
  updateVarianteCatalogoAction,
} from '../actions-variantes';
import { upsertStockUbicacion } from '@/lib/services/stock-ubicacion-service';

const validInput = {
  nombrePlantilla: 'Camiseta',
  nombreProducto: 'Camiseta',
  skuPrefijo: 'CAM',
  atributos: [
    { nombre: 'Talla', valores: ['S', 'M'] },
    { nombre: 'Color', valores: ['Azul', 'Rojo'] },
  ],
  precioCosto: 500,
  precioVenta: 900,
  stockInicial: 0,
  stockMinimo: 1,
  categoriaId: 'category-1',
  almacenId: 'warehouse-1',
  precios: [{ listaPrecioId: 'list-1', precio: 850 }],
};

describe('acciones de variantes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userWithFeature.current = {
      ...mocks.userWithFeature.current,
      planFeatures: { variantes: true, productos: true, 'listas-precios': true },
    };
    mocks.prisma.categoria.findFirst.mockResolvedValue({ catId: 'category-1' });
    mocks.prisma.almacen.findFirst.mockResolvedValue({ almacenId: 'warehouse-1' });
    mocks.prisma.listaPrecio.count.mockResolvedValue(1);
    mocks.prisma.producto.count.mockResolvedValue(0);
    mocks.prisma.producto.findMany.mockResolvedValue([]);
    mocks.transaction.producto.create.mockImplementation(async ({ data }) => ({
      id: `product-${String(data.sku)}`,
      nombre: data.nombre,
      sku: data.sku,
      atributoJson: data.atributoJson,
      precioCosto: data.precioCosto,
      precioVenta: data.precioVenta,
      stock: data.stock,
      almacenId: data.almacenId,
    }));
  });

  it('persiste cada combinación como producto vendible con SKU propio y stock cero', async () => {
    const result = await createPlantillaVariantesAction(validInput);

    expect(result).toMatchObject({ id: 'template-1', tenantId: 'tenant-a' });
    expect(mocks.transaction.producto.create).toHaveBeenCalledTimes(4);
    expect(mocks.transaction.producto.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        tenantId: 'tenant-a',
        plantillaId: 'template-1',
        esVariante: true,
        sku: 'CAM-S-AZUL',
        atributoJson: { Talla: 'S', Color: 'Azul' },
      }),
    }));
    expect(upsertStockUbicacion).not.toHaveBeenCalled();
    expect(mocks.transaction.producto.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ stock: 0 }) }));
  });

  it('rechaza una generación con stock inicial positivo sin entrada documentada', async () => {
    await expect(createPlantillaVariantesAction({ ...validInput, stockInicial: 3 })).rejects.toMatchObject({ code: 'STOCK_INICIAL_REQUIERE_ENTRADA' });
    expect(mocks.transaction.producto.create).not.toHaveBeenCalled();
  });
  it('reintenta con sufijo cuando un SKU base ya está ocupado por otro producto', async () => {
    mocks.prisma.producto.findMany.mockResolvedValueOnce([{
      id: 'other-product', sku: 'CAM-S-AZUL', plantillaId: null, atributoJson: null,
    }] as never).mockResolvedValue([] as never);

    const result = await createPlantillaVariantesAction(validInput);

    expect(result).toMatchObject({ id: 'template-1' });
    expect(mocks.transaction.producto.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ sku: 'CAM-S-AZUL-2' }),
    }));
  });

  it('re-ejecutar la generación devuelve las variantes existentes sin duplicarlas', async () => {
    const products = [
      ['CAM-S-AZUL', { Talla: 'S', Color: 'Azul' }],
      ['CAM-S-ROJO', { Talla: 'S', Color: 'Rojo' }],
      ['CAM-M-AZUL', { Talla: 'M', Color: 'Azul' }],
      ['CAM-M-ROJO', { Talla: 'M', Color: 'Rojo' }],
    ].map(([sku, atributoJson]) => ({
      id: `product-${String(sku)}`, sku, plantillaId: 'template-1', atributoJson,
    }));
    mocks.prisma.producto.findMany.mockResolvedValueOnce(products as never);
    mocks.prisma.productoPlantilla.findFirst.mockResolvedValue({
      id: 'template-1', tenantId: 'tenant-a', nombre: 'Camiseta', productos: products,
    } as never);

    const result = await createPlantillaVariantesAction(validInput);

    expect(result).toMatchObject({ id: 'template-1', productos: products });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.transaction.producto.create).not.toHaveBeenCalled();
  });

  it('reconoce la generación anterior aunque los SKU se hayan creado con sufijos por colisión', async () => {
    const products = [
      ['CAM-S-AZUL-2', { Talla: 'S', Color: 'Azul' }],
      ['CAM-S-ROJO', { Talla: 'S', Color: 'Rojo' }],
      ['CAM-M-AZUL', { Talla: 'M', Color: 'Azul' }],
      ['CAM-M-ROJO', { Talla: 'M', Color: 'Rojo' }],
    ].map(([sku, atributoJson]) => ({
      id: `product-${String(sku)}`, sku, plantillaId: 'template-1', atributoJson,
    }));
    mocks.prisma.productoPlantilla.findMany.mockResolvedValueOnce([{
      id: 'template-1', tenantId: 'tenant-a', nombre: 'Camiseta',
      atributos: validInput.atributos, productos: products,
    }] as never);

    const result = await createPlantillaVariantesAction(validInput);

    expect(result).toMatchObject({ id: 'template-1', productos: products });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('falla cerrada con SKU_NO_DISPONIBLE tras cinco colisiones concurrentes', async () => {
    mocks.transaction.producto.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

    await expect(createPlantillaVariantesAction(validInput)).rejects.toMatchObject({
      code: 'SKU_NO_DISPONIBLE',
    });
    expect(mocks.transaction.producto.create).toHaveBeenCalledTimes(5);
  });

  it('bloquea eliminar una plantilla que todavía tiene variantes', async () => {
    mocks.prisma.productoPlantilla.findFirst.mockResolvedValue({ id: 'template-1' } as never);
    mocks.prisma.producto.count.mockResolvedValue(1);

    await expect(deleteProductoPlantillaAction('template-1')).rejects.toMatchObject({
      code: 'PLANTILLA_CON_VARIANTES',
    });
    expect(mocks.prisma.productoPlantilla.delete).not.toHaveBeenCalled();
  });

  it('elimina una plantilla vacía dentro del tenant', async () => {
    mocks.prisma.productoPlantilla.findFirst.mockResolvedValue({ id: 'template-1' } as never);
    mocks.prisma.producto.count.mockResolvedValue(0);

    const result = await deleteProductoPlantillaAction('template-1');

    expect(result).toEqual({ id: 'template-1', eliminado: true });
    expect(mocks.prisma.productoPlantilla.delete).toHaveBeenCalledWith({
      where: { tenantId_id: { tenantId: 'tenant-a', id: 'template-1' } },
    });
  });

  it('rechaza borrar una plantilla de otro tenant', async () => {
    mocks.prisma.productoPlantilla.findFirst.mockResolvedValue(null);

    await expect(deleteProductoPlantillaAction('template-foreign')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.prisma.producto.count).not.toHaveBeenCalled();
  });

  it('rechaza referencias de categoría fuera del tenant antes de abrir la transacción', async () => {
    mocks.prisma.categoria.findFirst.mockResolvedValue(null);

    await expect(createPlantillaVariantesAction(validInput)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('exige feature flag antes de consultar o crear variantes', async () => {
    mocks.userWithFeature.current = {
      ...mocks.userWithFeature.current,
      planFeatures: { variantes: false, productos: true, 'listas-precios': true },
    };

    await expect(createPlantillaVariantesAction(validInput)).rejects.toThrow('feature variantes required');
    expect(mocks.prisma.categoria.findFirst).not.toHaveBeenCalled();
  });

  it('solo permite editar SKU y precios de una variante del tenant activo', async () => {
    mocks.prisma.producto.findFirst
      .mockResolvedValueOnce({ id: 'variant-1' })
      .mockResolvedValueOnce(null);
    mocks.prisma.producto.update.mockResolvedValue({
      id: 'variant-1',
      sku: 'CAM-M-AZUL',
      precioCosto: 550,
      precioVenta: 950,
      stock: 3,
    });

    const result = await updateVarianteCatalogoAction({
      productoId: 'variant-1',
      sku: 'CAM-M-AZUL',
      precioCosto: 550,
      precioVenta: 950,
    });

    expect(result).toMatchObject({ id: 'variant-1', sku: 'CAM-M-AZUL' });
    expect(mocks.prisma.producto.findFirst).toHaveBeenNthCalledWith(1, {
      where: { id: 'variant-1', tenantId: 'tenant-a', esVariante: true },
      select: { id: true },
    });
    expect(mocks.prisma.producto.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'variant-1' },
      data: { sku: 'CAM-M-AZUL', precioCosto: 550, precioVenta: 950 },
    }));
  });
});
