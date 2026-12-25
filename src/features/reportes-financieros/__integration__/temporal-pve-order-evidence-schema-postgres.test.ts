import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { deleteAdminTenant } from '@/features/admin/server/admin-global-queries';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

assertDisposableDatabase(process.env);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const actor: AuthenticatedUser = { userId: 'qa-admin', email: 'admin@test.local', name: 'QA admin', role: 'admin', isActive: true };
const created = new Date('2026-12-01T11:00:00Z');
const edited = new Date('2026-12-01T12:00:00Z');
const captured = new Date('2026-12-01T12:00:01Z');
const tenant = async () => {
  const name = 'pve-evidence-' + randomUUID();
  return (await prisma.tenant.create({ data: { nombre: name, slug: name } })).tenantId;
};
function hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
interface Overrides {
  revision?: number; previousId?: string | null; previousRevision?: number | null;
  previousRecordedAt?: Date | null; recordedAt?: Date; source?: string;
  currency?: string; scale?: number; total?: string; discount?: string; transport?: string;
}
async function insert(tenantId: string, orderId: string, o: Overrides = {}) {
  const id = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO temporal_order_money_evidence
      ("evidenceId","tenantId","orderId","contractVersion","revision","source","sourceRecordedAt","capturedAt",
      "originalCurrency","originalScale","totalMinor","merchandiseSubtotalMinor","combinedDiscountMinor","taxMinor","transportMinor",
      "lineFingerprint","evidenceFingerprint","supersedesId","supersedesRevision","supersedesRecordedAt")
    VALUES(${id},${tenantId},${orderId},1,${o.revision ?? 1},${o.source ?? 'PVE_DIRECT_ORDER_CREATE_V1'},
      ${o.recordedAt ?? created},${captured},${o.currency ?? 'CUP'},${o.scale ?? 2},${o.total ?? '950'}::numeric,
      1000,${o.discount ?? '100'}::numeric,0,${o.transport ?? '50'}::numeric,${hash(orderId)},${hash(id)},
      ${o.previousId ?? null},${o.previousRevision ?? null},${o.previousRecordedAt ?? null})
  `;
  return id;
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
});
afterAll(async () => prisma.$disconnect());

describe('PVE order evidence separate from sale in disposable PostgreSQL', () => {
  it('stores original pending-order evidence and exact components without creating a sale snapshot', async () => {
    const tenantId = await tenant();
    const order = await withTestTenant(tenantId, async () => {
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'Synthetic PVE' } });
      return prisma.venta.create({ data: { tenantId, puntoDeVentaId: pv.pvId, estado: 'PEDIDO', total: 950, descuento: 100, cantidad: 2 } });
    });
    const id = await insert(tenantId, order.ventaId);
    const [row] = await prisma.$queryRaw<Array<{ total: string; transport: string; revision: number }>>`
      SELECT "totalMinor"::text AS total, "transportMinor"::text AS transport, revision
      FROM temporal_order_money_evidence WHERE "evidenceId"=${id}
    `;
    expect(row).toEqual({ total: '950', transport: '50', revision: 1 });
    await withTestTenant(tenantId, async () => {
      expect(await prisma.temporalDocumentMoneySnapshot.count({ where: { tenantId } })).toBe(0);
      expect(await prisma.venta.findUnique({ where: { ventaId: order.ventaId } })).toMatchObject({ estado: 'PEDIDO', costoVentaFecha: null });
    });
  });
  it('requires exact sequential revision with previous identity/time and coherent currency/components', async () => {
    const tenantId = await tenant(); const orderId = randomUUID();
    const first = await insert(tenantId, orderId);
    const edit = { revision: 2, source: 'PVE_DIRECT_ORDER_DISCOUNT_EDIT_V1', previousId: first, previousRevision: 1,
      previousRecordedAt: created, recordedAt: edited, total: '850', discount: '200' };
    await expect(insert(tenantId, orderId, { ...edit, revision: 3 })).rejects.toThrow();
    await expect(insert(tenantId, orderId, { ...edit, previousRecordedAt: edited })).rejects.toThrow();
    await expect(insert(tenantId, orderId, { ...edit, recordedAt: new Date('2026-11-30T12:00:00Z') })).rejects.toThrow();
    await expect(insert(tenantId, orderId, { ...edit, total: '851' })).rejects.toThrow();
    await expect(insert(tenantId, orderId, { ...edit, currency: 'USD' })).rejects.toThrow();
    await expect(insert(tenantId, orderId, { ...edit, scale: 4 })).rejects.toThrow();
    await expect(insert(tenantId, orderId, edit)).resolves.toBeDefined();
    await expect(insert(tenantId, orderId, edit)).rejects.toThrow();
  });
  it('preserves immutable protected prior order evidence and restricts definitive tenant deletion', async () => {
    // Retained synthetic documentary identity without live document dependencies.
    const tenantId = await tenant(); const id = await insert(tenantId, randomUUID());
    await expect(prisma.$executeRaw`UPDATE temporal_order_money_evidence SET "totalMinor"=1 WHERE "evidenceId"=${id}`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM temporal_order_money_evidence WHERE "evidenceId"=${id}`).rejects.toThrow(/append-only/);
    await expect(deleteAdminTenant({ tenantId }, actor)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(prisma.tenant.delete({ where: { tenantId } })).rejects.toMatchObject({ code: 'P2003' });
    expect(await prisma.tenant.findUnique({ where: { tenantId } })).not.toBeNull();
  });
});
