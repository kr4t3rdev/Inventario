import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prismaPlatform as prisma } from '@/lib/db/platform-prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { applyAffiliateCreditsToLicensePreviewAction, assignReferralPerkAction, confirmReferredTenantPaymentAction, getAffiliateAdminSummaryAction, getAffiliateDashboardAction } from '../actions';
import { deleteLicenciaAction } from '@/features/admin/actions';
import { deleteAdminLicense } from '@/features/admin/server/admin-global-queries';

assertDisposableDatabase(process.env);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));

const tag = `r29-aff-${randomUUID()}`;
const future = new Date(Date.now() + 30 * 86400000);
const admin = { userId: tag, email: `${tag}@test.local`, name: tag, isActive: true, role: 'admin' as const };
let planId: string;
async function tenant() {
  const id = `${tag}-${randomUUID()}`;
  await prisma.tenant.create({ data: { tenantId: id, nombre: id, slug: id } });
  return id;
}
async function referrer() {
  const id = await tenant();
  await prisma.affiliateProfile.create({ data: { tenantId: id, referralCode: id } });
  return id;
}
async function license(tenantId: string, snapshot: number | null = 75) {
  return prisma.tenantLicense.create({ data: { tenantId, planId, expiracion: future, listPriceUsd: snapshot, finalPriceUsd: snapshot, featureOverrides: { productos: true } } });
}
async function referred(referrerTenantId: string, status = 'registered', snapshot: number | null = 75) {
  const referredTenantId = await tenant();
  const source = await license(referredTenantId, snapshot);
  const referral = await prisma.affiliateReferral.create({ data: { referrerTenantId, referredTenantId, status, referredPlanId: planId, ...(status === 'credited' ? { firstConfirmedLicenseId: source.tenantLicenseId } : {}) } });
  return { referralId: referral.referralId, sourceTenantLicenseId: source.tenantLicenseId };
}
async function historical(id: string, n: number) {
  for (let i = 0; i < n; i++) {
    // Synthetic historical credited cohort; no new payout or real records.
    await prisma.affiliateReferral.create({ data: { referrerTenantId: id, referredTenantId: await tenant(), status: 'credited' } });
  }
}
async function confirm(input: Awaited<ReturnType<typeof referred>>) {
  vi.mocked(getCurrentUser).mockResolvedValue(admin);
  return confirmReferredTenantPaymentAction(input);
}
async function ledger(id: string) { return prisma.affiliateCommissionLedger.findMany({ where: { referrerTenantId: id }, orderBy: { commissionRate: 'asc' } }); }

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  await prisma.user.create({ data: { ...admin, password: 'synthetic-only' } });
  planId = (await prisma.plan.create({ data: { nombre: tag, precio: 75, referralDiscountUsd: 10, duracionDias: 30 } })).planId;
});

describe('R29 ordinary affiliate documentary rules (disposable PostgreSQL)', () => {
  it.each([[0, .05, 1], [9, .05, 0], [10, .07, 2], [49, .07, 0], [50, .1, 3]])('#203 counts current confirmation once: %s earlier', async (count, rate, slots) => {
    const id = await referrer();
    await historical(id, count);
    expect(await confirm(await referred(id))).toMatchObject({ success: true });
    const entries = await ledger(id);
    expect(entries.map(x => Number(x.commissionRate))).toEqual([rate]);
    expect(await prisma.affiliatePerkGrant.count({ where: { tenantId: id } })).toBe(slots);
  });

  it('#204 preserves adjacent tier boundary for two independent confirmations', async () => {
    const id = await referrer();
    await historical(id, 9);
    const a = await referred(id), b = await referred(id);
    const results = await Promise.all([confirm(a), confirm(b)]);
    expect(results.map(x => x.success)).toEqual([true, true]);
    expect((await ledger(id)).map(x => Number(x.commissionRate))).toEqual([.05, .07]);
    expect(await prisma.affiliatePerkGrant.count({ where: { tenantId: id } })).toBe(2);
  });

  it('#205 preserves original list price and consistent referred preview on both views', async () => {
    const id = await referrer(), parent = await referrer();
    const current = await license(id);
    await prisma.affiliateReferral.create({ data: { referrerTenantId: parent, referredTenantId: id } });
    const src = await referred(id);
    await prisma.affiliateReferral.update({ where: { referralId: src.referralId }, data: { status: 'credited' } });
    await prisma.affiliateCommissionLedger.create({ data: { ...src, referrerTenantId: id, basePlanPrice: 75, commissionRate: '.05', commissionAmount: 20 } });
    await prisma.affiliateCreditBalance.create({ data: { tenantId: id, availableCredit: 20, carryOverCredit: 20 } });
    vi.mocked(getCurrentUser).mockResolvedValue({ ...admin, role: 'regularUser', tenantId: id, tenantRole: 'manager' });
    const dashboard = await getAffiliateDashboardAction(undefined);
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    const summary = await getAffiliateAdminSummaryAction(undefined);
    const preview = await applyAffiliateCreditsToLicensePreviewAction({ tenantLicenseId: current.tenantLicenseId });
    expect(dashboard).toMatchObject({ success: true, data: { nextLicensePreview: { listPriceUsd: 75, finalPriceUsd: 45 } } });
    expect(summary.success && summary.data?.find(x => x.tenantId === id)).toMatchObject({ listPriceUsd: 75, finalPriceUsd: 45 });
    expect(preview).toMatchObject({ success: true, data: { listPriceUsd: 75, finalPriceUsd: 45, creditAppliedUsd: 20 } });
    const saved = await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } });
    expect([Number(saved.listPriceUsd), Number(saved.finalPriceUsd)]).toEqual([75,45]);
  });

  it('#205 does not invent a legacy issued base from the current catalog', async () => {
    const id = await referrer(), current = await license(id, null);
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    expect(await applyAffiliateCreditsToLicensePreviewAction({ tenantLicenseId: current.tenantLicenseId })).toMatchObject({ success: false, error: { code: 'LICENSE_PRICE_EVIDENCE_MISSING' } });
    expect(await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } })).toEqual(current);
  });

  it('#205 current quote retains existing license documentary base even if catalog differs', async () => {
    const id = await referrer(), current = await license(id, 35);
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    expect(await applyAffiliateCreditsToLicensePreviewAction({ tenantLicenseId: current.tenantLicenseId })).toMatchObject({ success: true, data: { listPriceUsd: 35, finalPriceUsd: 35 } });
    expect(Number((await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } })).listPriceUsd)).toBe(35);
  });

  it('#205 historical balance/ledger disagreement is exposed and does not create a preview', async () => {
    const id = await referrer(), current = await license(id);
    const source = await referred(id);
    await prisma.affiliateCommissionLedger.create({ data: { ...source, referrerTenantId: id, basePlanPrice: 75, commissionRate: '.05', commissionAmount: 20 } });
    const balance = await prisma.affiliateCreditBalance.create({ data: { tenantId: id, availableCredit: 30, carryOverCredit: 30 } });
    vi.mocked(getCurrentUser).mockResolvedValue({ ...admin, role: 'regularUser', tenantId: id, tenantRole: 'manager' });
    const dashboard = await getAffiliateDashboardAction(undefined);
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    const summary = await getAffiliateAdminSummaryAction(undefined);
    const preview = await applyAffiliateCreditsToLicensePreviewAction({ tenantLicenseId: current.tenantLicenseId });
    expect(dashboard).toMatchObject({ success: true, data: { creditAvailableUsd: 20, creditReconciliationRequired: true, nextLicensePreview: null } });
    expect(summary.success && summary.data?.find(x => x.tenantId === id)).toMatchObject({ availableCreditUsd: 20, creditReconciliationRequired: true, finalPriceUsd: null });
    expect(preview).toMatchObject({ success: false, error: { code: 'AFFILIATE_CREDIT_RECONCILIATION_REQUIRED' } });
    expect(await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } })).toEqual(current);
    expect(await prisma.affiliateCreditBalance.findUniqueOrThrow({ where: { tenantId: id } })).toEqual(balance);
    expect((await ledger(id)).map(row => Number(row.commissionAmount))).toEqual([20]);
  });

  it('#206 audit failure leaves license preview unchanged', async () => {
    const id = await referrer(), current = await license(id);
    const source = await referred(id);
    await prisma.affiliateCommissionLedger.create({ data: { ...source, referrerTenantId: id, basePlanPrice: 75, commissionRate: '.05', commissionAmount: 20 } });
    await prisma.affiliateCreditBalance.create({ data: { tenantId: id, availableCredit: 20 } });
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    const failure = vi.spyOn(AuditLogService, 'logStrict').mockRejectedValueOnce(new Error('synthetic audit failure'));
    try {
      expect(await applyAffiliateCreditsToLicensePreviewAction({ tenantLicenseId: current.tenantLicenseId })).toMatchObject({ success: false });
      expect(failure).toHaveBeenCalledOnce();
      expect(await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } })).toEqual(current);
    } finally { failure.mockRestore(); }
  });

  it('#207 simultaneous ordinary distinct perk assignments preserve both features', async () => {
    const id = await referrer(), current = await license(id);
    const grants = await Promise.all([1,2].map(slotIndex => prisma.affiliatePerkGrant.create({ data: { tenantId: id, milestone: 'tier-2', slotIndex, grantedSlots: 2 } })));
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    const features = ['referral-priority-support','referral-extra-export-pack'];
    const results = await Promise.all(grants.map((grant, i) => assignReferralPerkAction({ perkGrantId: grant.perkGrantId, tenantLicenseId: current.tenantLicenseId, featureKey: features[i] })));
    expect(results.map(x => x.success)).toEqual([true,true]);
    expect((await prisma.tenantLicense.findUniqueOrThrow({ where: { tenantLicenseId: current.tenantLicenseId } })).featureOverrides).toEqual({ productos: true, [features[0]]: true, [features[1]]: true });
    expect(await prisma.affiliatePerkGrant.count({ where: { tenantId: id, status: 'assigned' } })).toBe(2);
  });

  it('#209 uses documentary license list price, not catalog price', async () => {
    const id = await referrer(), src = await referred(id, 'registered', 35);
    expect(await confirm(src)).toMatchObject({ success: true });
    const [entry] = await ledger(id);
    expect([Number(entry.basePlanPrice), Number(entry.commissionAmount)]).toEqual([35,1.75]);
  });

  it('#209 missing historical price returns explicit failure without fabricated commission', async () => {
    const id = await referrer(), src = await referred(id, 'registered', null);
    expect(await confirm(src)).toMatchObject({ success: false });
    expect(await ledger(id)).toEqual([]);
    expect((await prisma.affiliateReferral.findUniqueOrThrow({ where: { referralId: src.referralId } })).status).toBe('registered');
  });

  it.each(['web','mobile'] as const)('#210 %s deletion preserves a commissioned historical license', async (surface) => {
    const id = await referrer(), src = await referred(id);
    expect(await confirm(src)).toMatchObject({ success: true });
    const before = await ledger(id);
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    if (surface === 'web') expect(await deleteLicenciaAction(src.sourceTenantLicenseId)).toMatchObject({ success: false });
    else await expect(deleteAdminLicense({ tenantLicenseId: src.sourceTenantLicenseId }, admin)).rejects.toThrow();
    expect(await prisma.tenantLicense.findUnique({ where: { tenantLicenseId: src.sourceTenantLicenseId } })).not.toBeNull();
    expect(await ledger(id)).toEqual(before);
  });
  it.each(['web','mobile'] as const)('#210 %s permits unused license deletion (positive control)', async surface => {
    const current = await license(await tenant());
    vi.mocked(getCurrentUser).mockResolvedValue(admin);
    if (surface === 'web') expect(await deleteLicenciaAction(current.tenantLicenseId)).toMatchObject({ success: true });
    else expect(await deleteAdminLicense({ tenantLicenseId: current.tenantLicenseId }, admin)).toMatchObject({ success: true });
    expect(await prisma.tenantLicense.findUnique({ where: { tenantLicenseId: current.tenantLicenseId } })).toBeNull();
  });

});
