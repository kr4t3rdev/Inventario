import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import type { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { deleteAdminTenant } from '@/features/admin/server/admin-global-queries';

assertDisposableDatabase(process.env);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const actor: AuthenticatedUser = { userId: 'qa-admin', email: 'admin@test.local', name: 'QA admin', role: 'admin', isActive: true };
const effective = new Date('2026-12-01T12:00:00Z');
const captured = new Date('2026-12-01T12:00:01Z');
const tenant = async () => {
  const name = 'temporal-retention-' + randomUUID();
  return (await prisma.tenant.create({ data: { nombre: name, slug: name } })).tenantId;
};

/** Synthetic archived documentary identity, deliberately without live sale dependencies. */
function retainedDocument(tenantId: string): Prisma.TemporalDocumentMoneySnapshotCreateManyInput {
  const documentId = randomUUID();
  return { tenantId, kind: 'SALE', documentId, saleId: documentId, contractVersion: 1, revision: 1,
    documentEffectiveAt: effective, capturedAt: captured, sourceRecordedAt: effective,
    source: 'HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1', sourceRef: 'synthetic-archive:' + documentId,
    scope: 'PRODUCT_ONLY', originalStatus: 'ACCREDITED', originalCurrency: 'CUP', originalScale: 2, totalMinor: '100',
    componentsStatus: 'NOT_AVAILABLE', componentsReason: 'MISSING_COMPONENTS',
    fxStatus: 'NOT_AVAILABLE', fxReason: 'MISSING_RATE',
    evidenceFingerprint: createHash('sha256').update(documentId).digest('hex'),
  };
}
const read = (tenantId: string) => withTestTenant(tenantId, () => prisma.temporalDocumentMoneySnapshot.findMany({ where: { tenantId } }));
const insert = (tenantId: string) => withTestTenant(tenantId, () => prisma.temporalDocumentMoneySnapshot.createMany({ data: [retainedDocument(tenantId)] }));

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
});
afterAll(async () => prisma.$disconnect());

describe('documentary retention in disposable PostgreSQL only', () => {
  it('rejects definitive business deletion and leaves retained document and tenant unchanged', async () => {
    const tenantId = await tenant();
    await insert(tenantId);
    const before = await read(tenantId);
    await expect(deleteAdminTenant({ tenantId }, actor)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.tenant.findUnique({ where: { tenantId } })).not.toBeNull();
    expect(await read(tenantId)).toEqual(before);
  });

  it('keeps definitive deletion of a synthetic tenant without evidence unchanged', async () => {
    const tenantId = await tenant();
    await expect(deleteAdminTenant({ tenantId }, actor)).resolves.toMatchObject({ success: true, tenantId });
    expect(await prisma.tenant.findUnique({ where: { tenantId } })).toBeNull();
  });

  it('enforces restrictive relation at persistence regardless of precheck', async () => {
    const tenantId = await tenant();
    await insert(tenantId);
    const before = await read(tenantId);
    await expect(prisma.tenant.delete({ where: { tenantId } })).rejects.toMatchObject({ code: 'P2003' });
    expect(await prisma.tenant.findUnique({ where: { tenantId } })).not.toBeNull();
    expect(await read(tenantId)).toEqual(before);
  });

  it('preserves accepted evidence when a legitimate tenant deletion overlaps its transaction', async () => {
    const tenantId = await tenant();
    let deletion: Promise<{ deleted: boolean; code?: string }> | undefined;
    await withTestTenant(tenantId, () => prisma.$transaction(async (tx) => {
      await tx.temporalDocumentMoneySnapshot.createMany({ data: [retainedDocument(tenantId)] });
      deletion = prisma.tenant.delete({ where: { tenantId } }).then(
        () => ({ deleted: true }), (error: { code?: string }) => ({ deleted: false, code: error.code }),
      );
      // Release the ordinary capture transaction before awaiting the competing delete.
    }));
    expect(await deletion).toEqual({ deleted: false, code: 'P2003' });
    expect(await prisma.tenant.findUnique({ where: { tenantId } })).not.toBeNull();
    expect(await read(tenantId)).toHaveLength(1);
  });
});
