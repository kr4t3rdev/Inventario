import { resolveEffectivePlanFeatures, sanitizeFeatureFlags } from '@/lib/plan-features';

export interface LicenciaAnalytics {
  tenantId: string;
  tenantLicenseId: string;
  activa: boolean;
  inicio: Date;
  expiracion: Date;
  features: unknown;
  featureOverrides: unknown;
  plan: { features: unknown } | null;
}

/** Misma precedencia de features que autenticación; una licencia vigente por empresa. */
export function seleccionarTenantsAnalytics(licencias: LicenciaAnalytics[], ahora: Date): string[] {
  const actuales = new Map<string, LicenciaAnalytics>();
  for (const licencia of licencias) {
    if (!licencia.activa || licencia.inicio > ahora || licencia.expiracion <= ahora) continue;
    const previa = actuales.get(licencia.tenantId);
    if (!previa || licencia.inicio > previa.inicio
      || (licencia.inicio.getTime() === previa.inicio.getTime() && licencia.tenantLicenseId > previa.tenantLicenseId)) {
      actuales.set(licencia.tenantId, licencia);
    }
  }
  return [...actuales.values()].filter(l => resolveEffectivePlanFeatures({
    planFeatures: sanitizeFeatureFlags(l.plan?.features),
    featureOverrides: sanitizeFeatureFlags(l.featureOverrides),
    legacyLicenseFeatures: sanitizeFeatureFlags(l.features),
  })['cliente-analytics'] === true).map(l => l.tenantId).sort();
}
