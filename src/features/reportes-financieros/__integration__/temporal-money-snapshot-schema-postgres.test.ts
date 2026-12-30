import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';

assertDisposableDatabase(process.env);
const effective = new Date('2026-12-01T12:00:00Z');
const captured = new Date('2026-12-01T12:00:01Z');
let tenantId: string;
let saleId: string;
let returnId: string;

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  const prefix = 'temporal-money-' + randomUUID();
  const tenant = await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } });
  tenantId = tenant.tenantId;
  const user = await prisma.user.create({ data: { name: prefix, email: prefix + '@test.local', password: 'synthetic-only' } });
  await withTestTenant(tenantId, async () => {
    const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } });
    const sale = await prisma.venta.create({ data: {
      tenantId, puntoDeVentaId: pv.pvId, cantidad: 1, total: 1000, estado: 'FACTURADA', costoVentaFecha: effective,
    } });
    saleId = sale.ventaId;
    const refund = await prisma.devolucionVenta.create({ data: {
      tenantId, ventaId: saleId, subtotal: 100, descuento: 0, total: 100, moneda: 'CUP',
      createdById: user.userId, createdAt: effective,
    } });
    returnId = refund.devolucionId;
  });
});
afterAll(async () => prisma.$disconnect());

interface Overrides {
  id?: string; kind?: string; documentId?: string; revision?: number; supersedesId?: string | null;
  supersedesRevision?: number | null; capturedAt?: Date; originalScale?: number; totalMinor?: string;
  fingerprint?: string; fxStatus?: string; fxReason?: string | null; functionalCurrency?: string | null;
  functionalScale?: number | null; fxBasis?: string | null; rateDecimal?: string | null;
  rateNumerator?: string | null; rateDenominator?: string | null; rateEffectiveAt?: Date | null;
  rateRecordedAt?: Date | null; rateSourceRef?: string | null;
}
async function insert(p: Overrides = {}) {
  const id = p.id ?? randomUUID();
  const fingerprint = p.fingerprint ?? createHash('sha256').update(id).digest('hex');
  await prisma.$executeRaw`
    INSERT INTO temporal_document_money_snapshots
    ("snapshotId","tenantId","kind","documentId","saleId","contractVersion","revision","supersedesId","supersedesRevision",
     "documentEffectiveAt","capturedAt","sourceRecordedAt","source","sourceRef","scope",
     "originalStatus","originalCurrency","originalScale","totalMinor","componentsStatus","componentsReason",
     "fxStatus","fxReason","functionalCurrency","functionalScale","fxBasis","rateDecimal","rateNumerator","rateDenominator",
     "rateEffectiveAt","rateRecordedAt","rateSourceRef","evidenceFingerprint")
    VALUES(${id},${tenantId},${p.kind ?? 'SALE'},${p.documentId ?? saleId},${saleId},1,${p.revision ?? 1},
     ${p.supersedesId ?? null},${p.supersedesRevision ?? null},${effective},${p.capturedAt ?? captured},${effective},
     'WRITER_DOCUMENT_SNAPSHOT_V1','fixture-source','PRODUCT_ONLY','ACCREDITED','CUP',
     ${p.originalScale ?? 2},${p.totalMinor ?? '1000'}::numeric,'NOT_AVAILABLE','MISSING_COMPONENTS',
     ${p.fxStatus ?? 'NOT_AVAILABLE'},${p.fxReason === undefined ? 'MISSING_RATE' : p.fxReason},
     ${p.functionalCurrency ?? null},${p.functionalScale ?? null},${p.fxBasis ?? null},
     ${p.rateDecimal ?? null}::numeric,${p.rateNumerator ?? null}::numeric,${p.rateDenominator ?? null}::numeric,
     ${p.rateEffectiveAt ?? null},${p.rateRecordedAt ?? null},${p.rateSourceRef ?? null},${fingerprint})
  `;
  return { id, fingerprint };
}

describe('Temporal monetary snapshot: additive documentary QA schema', () => {
  let first: Awaited<ReturnType<typeof insert>>;
  it('retains immutable originals of real synthetic sale and own-date return without updating documents', async () => {
    first = await insert();
    await insert({ kind: 'RETURN', documentId: returnId, totalMinor: '100' });
    const [row] = await prisma.$queryRaw<Array<{ amount: string; scale: number }>>`
      SELECT "totalMinor"::text AS amount, "originalScale" AS scale
      FROM temporal_document_money_snapshots WHERE "snapshotId"=${first.id}
    `;
    expect(row).toEqual({ amount: '1000', scale: 2 });
    await withTestTenant(tenantId, async () => {
      expect(await prisma.venta.findUnique({ where: { ventaId: saleId } })).toMatchObject({ total: 1000, costoVentaFecha: effective });
      expect(await prisma.devolucionVenta.findUnique({ where: { devolucionId: returnId } })).toMatchObject({ total: 100, createdAt: effective });
    });
  });
  it('prevents duplicate revisions/fingerprints, skipped or cross-document parent; allows next exact revision', async () => {
    await expect(insert()).rejects.toThrow();
    await expect(insert({ revision: 2, supersedesId: first.id, supersedesRevision: 1, fingerprint: first.fingerprint })).rejects.toThrow();
    await expect(insert({ revision: 3, supersedesId: first.id, supersedesRevision: 1 })).rejects.toThrow();
    await expect(insert({ kind: 'RETURN', documentId: returnId, revision: 2, supersedesId: first.id, supersedesRevision: 1 })).rejects.toThrow();
    await expect(insert({ revision: 2, supersedesId: first.id, supersedesRevision: 1 })).resolves.toBeDefined();
  });
  it('rejects contradictory timestamps, scale and amounts, and refuses update/delete of synthetic snapshot', async () => {
    const next = { kind: 'RETURN', documentId: returnId, revision: 2 };
    const [parent] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "snapshotId" AS id FROM temporal_document_money_snapshots
      WHERE "tenantId"=${tenantId} AND "kind"='RETURN' AND "documentId"=${returnId}
    `;
    const base = { ...next, supersedesId: parent.id, supersedesRevision: 1 };
    await expect(insert({ ...base, originalScale: 19 })).rejects.toThrow(/temporal_money_original/);
    await expect(insert({ ...base, totalMinor: '-1' })).rejects.toThrow(/temporal_money_original/);
    await expect(insert({ ...base, capturedAt: new Date('2026-11-30T00:00Z') })).rejects.toThrow(/temporal_money_identity/);
    await expect(prisma.$executeRaw`UPDATE temporal_document_money_snapshots SET "totalMinor"=2 WHERE "snapshotId"=${first.id}`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM temporal_document_money_snapshots WHERE "snapshotId"=${first.id}`).rejects.toThrow(/append-only/);
  });
  it('requires exact foreign-rate ratio and availability before effective date, no inference from current rate', async () => {
    const [parent] = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "snapshotId" AS id FROM temporal_document_money_snapshots
      WHERE "tenantId"=${tenantId} AND "kind"='RETURN' AND "documentId"=${returnId}
    `;
    const rate: Overrides = { kind: 'RETURN', documentId: returnId, revision: 2, supersedesId: parent.id, supersedesRevision: 1,
      fxStatus: 'ACCREDITED', fxReason: null, functionalCurrency: 'USD', functionalScale: 4, fxBasis: 'DOCUMENTARY_RATE',
      rateDecimal: '0.125', rateNumerator: '1', rateDenominator: '8', rateEffectiveAt: effective, rateRecordedAt: effective,
      rateSourceRef: 'fixture-rate' };
    await expect(insert({ ...rate, rateNumerator: '2' })).rejects.toThrow(/temporal_money_fx/);
    await expect(insert({ ...rate, rateRecordedAt: captured })).rejects.toThrow(/temporal_money_fx/);
    await expect(insert(rate)).resolves.toBeDefined();
  });
});
