import { describe, expect, it } from 'vitest';
import {
  createLicenciaSchema,
  createPlanSchema,
  updateLicenciaSchema,
  updatePlanSchema,
} from '../schemas';

describe('schemas admin de mapas JSON con Zod 4', () => {
  it('aplica el default de featureOverrides al crear licencia', () => {
    expect(createLicenciaSchema.parse({
      tenantId: 'tenant-1',
      planId: 'plan-1',
      inicio: '2026-01-01',
      expiracion: '2027-01-01',
    }).featureOverrides).toEqual({});
  });

  it('valida featureOverrides de actualización como mapa de booleanos', () => {
    expect(updateLicenciaSchema.parse({
      id: 'license-1',
      featureOverrides: { ventas: true },
    }).featureOverrides).toEqual({ ventas: true });
  });

  it('aplica el default de features al crear plan', () => {
    expect(createPlanSchema.parse({
      nombre: 'Plan',
      duracionDias: 30,
      maxUsuarios: 1,
      maxAlmacenes: 1,
      maxProductos: 10,
      maxPuntosVenta: 1,
    }).features).toEqual({});
  });

  it('valida features de actualización como mapa de booleanos', () => {
    expect(updatePlanSchema.parse({
      planId: 'plan-1',
      features: { ventas: true },
    }).features).toEqual({ ventas: true });
  });

  it('rechaza valores que no son booleanos', () => {
    expect(updateLicenciaSchema.safeParse({
      id: 'license-1',
      featureOverrides: { ventas: 'true' },
    }).success).toBe(false);
    expect(updatePlanSchema.safeParse({
      planId: 'plan-1',
      features: { ventas: 1 },
    }).success).toBe(false);
  });
});
