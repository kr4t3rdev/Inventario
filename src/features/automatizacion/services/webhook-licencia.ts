import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { resolveEffectivePlanFeatures, sanitizeFeatureFlags } from '@/lib/plan-features';

/** Entitlement externo independiente de la captura/triggers. No habilitar demos ni licencias de prueba. */
export async function tieneLicenciaWebhook(tx: Prisma.TransactionClient, tenantId: string, ahora: Date): Promise<boolean> {
  if (!tenantId || getTenantContext()?.tenantId !== tenantId || !Number.isFinite(ahora.getTime())) throw new Error('Contexto de licencia inválido');
  const licencia = await tx.tenantLicense.findFirst({
    where: { tenantId, activa: true, inicio: { lte: ahora }, expiracion: { gt: ahora } },
    orderBy: [{ inicio: 'desc' }, { tenantLicenseId: 'desc' }],
    select: { tenantId: true, isDemo: true, isAdminTest: true, features: true, featureOverrides: true, plan: { select: { features: true } } },
  });
  if (!licencia || licencia.tenantId !== tenantId || licencia.isDemo || licencia.isAdminTest) return false;
  return resolveEffectivePlanFeatures({
    planFeatures: sanitizeFeatureFlags(licencia.plan?.features),
    featureOverrides: sanitizeFeatureFlags(licencia.featureOverrides),
    legacyLicenseFeatures: sanitizeFeatureFlags(licencia.features),
  })['automatizacion-webhooks'] === true;
}
