import { describe, expect, it } from 'vitest';
import { stockUbicacionQuerySchema } from './schemas';

describe('consulta de stock por ubicación con Zod 4', () => {
  it('conserva el mensaje para un tipo de ubicación inválido', () => {
    const result = stockUbicacionQuerySchema.safeParse({
      ubicacionId: 'ubicacion-1',
      tipoUbicacion: 'desconocido',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: ['tipoUbicacion'],
          message: 'tipoUbicacion debe ser "almacen" o "punto_venta"',
        }),
      ]));
    }
  });
});
