import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/clientes/actions', () => ({}));
vi.mock('@/features/productos/actions', () => ({}));
vi.mock('@/features/transferencias/actions', () => ({}));

import { clienteSchema } from './clientes-form';
import { productoTransferenciaSchema } from '@/features/transferencias/components/transferencias-form';
import { restockSchema } from '@/features/productos/components/restock-form';

describe('mensajes requeridos de formularios con Zod 4', () => {
  it.each([
    ['cliente', clienteSchema.shape.nombre, 'El campo Nombre no ha sido rellenado'],
    ['transferencia', productoTransferenciaSchema.shape.productoId, 'Seleccione un producto'],
    ['reposición', restockSchema.shape.moneda, 'El campo Moneda no ha sido seleccionada'],
  ])('%s conserva el mensaje', (_nombre, schema, message) => {
    expect(schema.safeParse(undefined).error?.issues[0].message).toBe(message);
  });

  it('conserva las restricciones de cantidad de transferencia', () => {
    expect(productoTransferenciaSchema.shape.cantidad.safeParse(0).success).toBe(false);
    expect(productoTransferenciaSchema.shape.cantidad.safeParse(1.5).success).toBe(false);
    expect(productoTransferenciaSchema.shape.cantidad.safeParse(1).success).toBe(true);
  });
});
