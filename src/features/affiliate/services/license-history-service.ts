import type { Prisma } from '@/generated/prisma/client';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { ActionError } from '@/lib/server-actions';

/** Preserve the issued license and every affiliate financial reference. */
export async function deleteAffiliateHistorySafeLicense(tx: Prisma.TransactionClient, tenantLicenseId: string) {
  const identity = await tx.tenantLicense.findUnique({ where: { tenantLicenseId }, select: { tenantId: true } });
  if (!identity) throw new ActionError('Licencia no encontrada', 'NOT_FOUND');
  await acquireAccountingTenantLock(tx, identity.tenantId);
  const license = await tx.tenantLicense.findUnique({
    where: { tenantLicenseId },
    select: { tenantLicenseId: true, tenantId: true, _count: { select: {
      confirmedAffiliateReferrals: true, sourceAffiliateCommissions: true, appliedAffiliateCommissions: true,
    } } },
  });
  if (!license) throw new ActionError('Licencia no encontrada', 'NOT_FOUND');
  if (license._count.confirmedAffiliateReferrals || license._count.sourceAffiliateCommissions || license._count.appliedAffiliateCommissions) {
    throw new ActionError('La licencia conserva historial financiero de afiliados y no puede eliminarse', 'LICENSE_AFFILIATE_HISTORY');
  }
  await tx.tenantLicense.delete({ where: { tenantLicenseId } });
  return license;
}
