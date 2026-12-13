import { describe, expect, it } from 'vitest';
import { seleccionarTenantsAnalytics, type LicenciaAnalytics } from '../jobs/analytics-eligibility';

const ahora = new Date('2026-12-12T12:00:00Z');
const licencia = (tenantId: string, extras: Partial<LicenciaAnalytics> = {}): LicenciaAnalytics => ({
  tenantId, tenantLicenseId: tenantId, activa: true, inicio: new Date('2026-01-01'),
  expiracion: new Date('2027-01-01'), features: null, featureOverrides: null,
  plan: { features: { 'cliente-analytics': true } }, ...extras,
});
describe('elegibilidad de analítica por licencia efectiva', () => {
  it('excluye vencidas, futuras, inactivas y overrides/plan que niegan acceso', () => {
    const legacy = { 'cliente-analytics': true };
    expect(seleccionarTenantsAnalytics([
      licencia('activa'), licencia('vencida', { expiracion: ahora }), licencia('futura', { inicio: new Date('2027-01-01') }),
      licencia('inactiva', { activa: false }), licencia('override-no', { featureOverrides: { 'cliente-analytics': false } }),
      licencia('plan-no', { features: legacy, plan: { features: { 'cliente-analytics': false } } }),
      licencia('legacy', { plan: null, features: legacy }), licencia('override-si', { plan: null, featureOverrides: legacy }),
      licencia('malformada', { plan: { features: { 'cliente-analytics': 'true' } } }),
    ], ahora)).toEqual(['activa', 'legacy', 'override-si']);
  });

  it('elige licencia vigente más reciente antes de evaluar la feature y deduplica', () => {
    expect(seleccionarTenantsAnalytics([
      licencia('duplicada', { tenantLicenseId: 'vieja' }),
      licencia('duplicada', { tenantLicenseId: 'nueva', inicio: new Date('2026-06-01'), featureOverrides: { 'cliente-analytics': false } }),
      licencia('permitida', { tenantLicenseId: 'old' }), licencia('permitida', { tenantLicenseId: 'new', inicio: new Date('2026-07-01') }),
    ], ahora)).toEqual(['permitida']);
  });
});
