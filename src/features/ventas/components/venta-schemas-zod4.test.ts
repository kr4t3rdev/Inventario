import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/productos/actions', () => ({}));
vi.mock('@/features/ventas/actions', () => ({}));

import { ventaSchema as interSchema } from './venta-Inter';
import { ventaSchema as ventaSchema } from './venta-form';
import { ventaSchema as enhancedSchema } from './enhanced-venta-form';

describe('mensajes requeridos de formularios de venta en Zod 4', () => {
  it.each([
    ['venta interactiva: producto', interSchema.shape.productoId, 'Seleccione un producto'],
    ['venta interactiva: punto', interSchema.shape.puntoDeVentaId, 'Seleccione un punto de venta'],
    ['venta: producto', ventaSchema.shape.productoId, 'El campo Producto no ha sido seleccionado'],
    ['venta: punto', ventaSchema.shape.puntoDeVentaId, 'El campo Punto de venta no ha sido seleccionado'],
    ['venta mejorada: producto', enhancedSchema.shape.productoId, 'El campo Producto no ha sido seleccionado'],
    ['venta mejorada: punto', enhancedSchema.shape.puntoDeVentaId, 'El campo Punto de venta no ha sido seleccionado'],
    ['venta mejorada: moneda', enhancedSchema.shape.moneda, 'El campo Moneda no ha sido seleccionada'],
  ])('%s conserva el mensaje', (_campo, schema, message) => {
    expect(schema.safeParse(undefined).error?.issues[0].message).toBe(message);
  });
});
