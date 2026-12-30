import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const db = vi.hoisted(() => ({
  tenant: { findUnique: vi.fn(), delete: vi.fn() },
  temporalDocumentMoneySnapshot: { findFirst: vi.fn() },
  temporalOrderMoneyEvidence: { findFirst: vi.fn() },
}));
vi.mock('@/lib/db/platform-prisma', () => ({ prismaPlatform: db }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { deleteAdminTenant } from '../server/admin-global-queries';

const actor: AuthenticatedUser = { userId: 'admin-1', name: 'Admin', email: 'admin@test.local', role: 'admin', isActive: true };
const input = { tenantId: 'tenant-1' };

beforeEach(() => {
  vi.resetAllMocks();
  db.tenant.findUnique.mockResolvedValue({ tenantId: input.tenantId, nombre: 'Empresa' });
  db.temporalDocumentMoneySnapshot.findFirst.mockResolvedValue(null);
  db.temporalOrderMoneyEvidence.findFirst.mockResolvedValue(null);
  db.tenant.delete.mockResolvedValue({ tenantId: input.tenantId });
});

describe('definitive tenant deletion preserves candidate documentary evidence', () => {
  it('blocks deletion when protected evidence exists, without mutating it', async () => {
    db.temporalDocumentMoneySnapshot.findFirst.mockResolvedValueOnce({ snapshotId: 'evidence-1' });
    await expect(deleteAdminTenant(input, actor)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('evidencia documental protegida') });
    expect(db.temporalDocumentMoneySnapshot.findFirst).toHaveBeenCalledWith({
      where: { tenantId: input.tenantId }, select: { snapshotId: true },
    });
    expect(db.tenant.delete).not.toHaveBeenCalled();
  });

  it('also blocks when only pending-order documentary evidence exists', async () => {
    db.temporalOrderMoneyEvidence.findFirst.mockResolvedValueOnce({ evidenceId: 'order-evidence-1' });
    await expect(deleteAdminTenant(input, actor)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(db.temporalOrderMoneyEvidence.findFirst).toHaveBeenCalledWith({
      where: { tenantId: input.tenantId }, select: { evidenceId: true },
    });
    expect(db.tenant.delete).not.toHaveBeenCalled();
  });

  it('keeps the former deletion path for a tenant without evidence', async () => {
    await expect(deleteAdminTenant(input, actor)).resolves.toMatchObject({ success: true, tenantId: input.tenantId });
    expect(db.tenant.delete).toHaveBeenCalledExactlyOnceWith({ where: { tenantId: input.tenantId } });
  });

  it('fails closed on documentary lookup failure, without turning it into evidence absence', async () => {
    const error = new Error('Documentary storage unavailable');
    db.temporalDocumentMoneySnapshot.findFirst.mockRejectedValueOnce(error);
    await expect(deleteAdminTenant(input, actor)).rejects.toBe(error);
    expect(db.tenant.delete).not.toHaveBeenCalled();
  });

  it('preserves not-found and unrelated delete errors', async () => {
    db.tenant.findUnique.mockResolvedValueOnce(null);
    await expect(deleteAdminTenant(input, actor)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.temporalDocumentMoneySnapshot.findFirst).not.toHaveBeenCalled();
    const error = new Error('Existing related documents');
    db.tenant.delete.mockRejectedValueOnce(error);
    await expect(deleteAdminTenant(input, actor)).rejects.toBe(error);
  });
});
