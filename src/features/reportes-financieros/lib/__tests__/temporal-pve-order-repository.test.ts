import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { buildPveOrderMoneyEvidence } from '../temporal-pve-order-money';
import { appendPveOrderEvidence, readLatestPveOrderEvidence, readPveOrderRow } from '../temporal-pve-order-repository';

const at = new Date('2026-12-01T11:00:00Z');
const document = { tenantId: 't1', ventaId: 'v1', estado: 'PEDIDO', deletedAt: null, ventaPadreId: null, createdAt: at, updatedAt: at,
  costoVentaFecha: null, total: 100, descuento: 0, items: [{ id: 'li', productoId: 'p1', cantidad: 1, precioUnitario: 100, total: 100 }] };
const evidence = buildPveOrderMoneyEvidence({ tenantId: 't1', orderId: 'v1', recordedAt: at, capturedAt: at, source: 'PVE_DIRECT_ORDER_CREATE_V1',
  document, documented: { currency: 'CUP', scale: 2, subtotalMinor: '100', discountMinor: '0', taxMinor: '0', transportMinor: '0', totalMinor: '100' } })!;
const makeDb = () => ({ venta: { findFirst: vi.fn() }, temporalOrderMoneyEvidence: { findFirst: vi.fn(), createMany: vi.fn() } });
const row = { ...evidence, evidenceId: 'ev1', totalMinor: { toFixed: () => '100' }, merchandiseSubtotalMinor: { toFixed: () => '100' },
  combinedDiscountMinor: { toFixed: () => '0' }, taxMinor: { toFixed: () => '0' }, transportMinor: { toFixed: () => '0' } };
const tx = (db: ReturnType<typeof makeDb>) => db as unknown as Prisma.TransactionClient;

describe('PVE repository inside writer transaction', () => {
  it('reads current persisted order and lines with explicit identity', async () => {
    const db = makeDb(); db.venta.findFirst.mockResolvedValue(document);
    expect(await readPveOrderRow(tx(db), 't1', 'v1')).toEqual(document);
    expect(db.venta.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 't1', ventaId: 'v1' } }));
  });
  it('reads only newest revision and converts exact Decimal evidence to strings', async () => {
    const db = makeDb(); db.temporalOrderMoneyEvidence.findFirst.mockResolvedValue(row);
    expect(await readLatestPveOrderEvidence(tx(db), 't1', 'v1')).toEqual({ ...evidence, evidenceId: 'ev1' });
    expect(db.temporalOrderMoneyEvidence.findFirst).toHaveBeenCalledWith({ where: { tenantId: 't1', orderId: 'v1' }, orderBy: { revision: 'desc' } });
  });
  it('returns unresolved on missing or unsupported latest evidence, with no fallback query', async () => {
    const db = makeDb(); db.temporalOrderMoneyEvidence.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...row, originalScale: 4 });
    expect(await readLatestPveOrderEvidence(tx(db), 't1', 'v1')).toBeNull();
    expect(await readLatestPveOrderEvidence(tx(db), 't1', 'v1')).toBeNull();
    expect(db.temporalOrderMoneyEvidence.findFirst).toHaveBeenCalledTimes(2);
  });
  it('appends exactly one immutable revision or replays the exact evidence only', async () => {
    const db = makeDb(); db.temporalOrderMoneyEvidence.createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    db.temporalOrderMoneyEvidence.findFirst.mockResolvedValue(row);
    expect(await appendPveOrderEvidence(tx(db), evidence)).toEqual({ status: 'CREATED', evidenceId: 'ev1' });
    expect(await appendPveOrderEvidence(tx(db), evidence)).toEqual({ status: 'REPLAY', evidenceId: 'ev1' });
    expect(db.temporalOrderMoneyEvidence.createMany).toHaveBeenCalledWith({ data: evidence, skipDuplicates: true });
  });
  it('does not hide a conflict or genuine persistence failure', async () => {
    const db = makeDb(); db.temporalOrderMoneyEvidence.createMany.mockResolvedValue({ count: 0 });
    db.temporalOrderMoneyEvidence.findFirst.mockResolvedValue({ ...row, evidenceFingerprint: 'different' });
    await expect(appendPveOrderEvidence(tx(db), evidence)).rejects.toThrow('EVIDENCIA_PEDIDO_EN_CONFLICTO');
    const error = new Error('persist failure'); db.temporalOrderMoneyEvidence.createMany.mockRejectedValueOnce(error);
    await expect(appendPveOrderEvidence(tx(db), evidence)).rejects.toBe(error);
  });
});
