import { describe, expect, it } from 'vitest';
import {
  diffPlanFeatures, mergePlanFeatures, normalizarPlanFeatures, planCatalogSync,
} from '@/features/planes/catalog-sync';

describe('sincronización pura de Plan.features', () => {
  it('aplica el catálogo sin perder claves extras, incluso valores no booleanos', () => {
    const existing = { 'crm-cdp': false, legacy: true, widget: { size: 2 }, note: null };
    const canonical = { 'crm-cdp': true, 'cliente-retencion': false };
    const merged = mergePlanFeatures(existing, canonical);

    expect(merged).toEqual({ ...existing, ...canonical });
    expect(existing['crm-cdp']).toBe(false);
    expect(mergePlanFeatures(merged, canonical)).toEqual(merged);
    expect(diffPlanFeatures(merged, canonical)).toEqual([]);
  });

  it('ordena los cambios e incluye tanto altas como cambios de valor', () => {
    expect(diffPlanFeatures({ 'crm-cdp': true }, {
      'crm-cdp': false, 'cliente-retencion': true,
    })).toEqual([
      { key: 'cliente-retencion', before: undefined, after: true },
      { key: 'crm-cdp', before: true, after: false },
    ]);
  });

  it('preserva JSON válido y rechaza datos no representables como mapa', () => {
    const stored = { legacy: ['a'], flags: { v: true }, unknown: null };
    expect(normalizarPlanFeatures(stored)).toEqual(stored);
    for (const invalid of [null, 'crm-cdp', ['crm-cdp']]) {
      expect(() => normalizarPlanFeatures(invalid)).toThrow();
    }
  });

  it('planifica solo planes canónicos con diferencias, sin modificar la entrada', () => {
    const plans = [
      { planId: '1', nombre: 'Profesional', features: { 'crm-cdp': false, extra: true } },
      { planId: '2', nombre: 'Legacy', features: { extra: true } },
      { planId: '3', nombre: 'constructor', features: {} },
      { planId: '4', nombre: 'Profesional', features: { 'crm-cdp': true } },
    ];
    const snapshot = structuredClone(plans);
    expect(planCatalogSync(plans, { Profesional: { 'crm-cdp': true } })).toEqual([
      { planId: '1', nombre: 'Profesional', changes: [
        { key: 'crm-cdp', before: false, after: true },
      ] },
    ]);
    expect(plans).toEqual(snapshot);
  });
});
