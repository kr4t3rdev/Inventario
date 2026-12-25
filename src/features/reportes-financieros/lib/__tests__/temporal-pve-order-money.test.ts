import { describe, expect, it } from 'vitest';
import { buildPveOrderMoneyEvidence, hashPveOrderLines } from '../temporal-pve-order-money';

const createdAt = new Date('2026-12-01T11:00:00Z');
const capturedAt = new Date('2026-12-01T11:00:01Z');
const lines = [
  { id: 'line-a', productoId: 'p1', cantidad: 2, precioUnitario: 500, total: 1000 },
  { id: 'line-b', productoId: 'p2', cantidad: 1, precioUnitario: 100, total: 100 },
];
const order = { tenantId: 't1', ventaId: 'v1', estado: 'PEDIDO', deletedAt: null, ventaPadreId: null,
  createdAt, total: 1075, descuento: 75, items: lines };
const documented = { currency: 'CUP', scale: 2, subtotalMinor: '1100', discountMinor: '75', taxMinor: '0', transportMinor: '50', totalMinor: '1075' };
const input = { tenantId: 't1', orderId: 'v1', recordedAt: createdAt, capturedAt, source: 'PVE_DIRECT_ORDER_CREATE_V1' as const,
  document: order, documented };

describe('new direct PVE order documentary evidence (not a sale fact)', () => {
  it('retains explicit exact scale, components, revision and actual source timestamp', () => {
    const evidence = buildPveOrderMoneyEvidence(input);
    expect(evidence).toMatchObject({ tenantId: 't1', orderId: 'v1', contractVersion: 1, revision: 1,
      source: 'PVE_DIRECT_ORDER_CREATE_V1', sourceRecordedAt: createdAt, capturedAt, originalCurrency: 'CUP', originalScale: 2,
      totalMinor: '1075', merchandiseSubtotalMinor: '1100', combinedDiscountMinor: '75', taxMinor: '0', transportMinor: '50',
      lineFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), evidenceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      supersedesId: null, supersedesRevision: null, supersedesRecordedAt: null });
    expect(evidence).not.toHaveProperty('documentEffectiveAt');
    expect(evidence).not.toHaveProperty('functionalCurrency');
  });

  it('does not infer missing amount, currency/scale, transport or source from the row', () => {
    expect(buildPveOrderMoneyEvidence({ ...input, documented: null })).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, documented: { ...documented, currency: null } })).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, documented: { ...documented, scale: null } })).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, documented: { ...documented, transportMinor: null } })).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, source: 'UNRESOLVED' })).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, capturedAt: new Date('2026-12-01T10:59:59Z') })).toBeNull();
  });

  it('rejects mismatching identity, non-pending/removed/child row, and historical creation misattribution', () => {
    for (const document of [{ ...order, tenantId: 't2' }, { ...order, ventaId: 'v2' },
      { ...order, estado: 'ENTREGADA' }, { ...order, deletedAt: createdAt }, { ...order, ventaPadreId: 'p' },
      { ...order, createdAt: new Date('2026-11-30T11:00:00Z') }]) {
      expect(buildPveOrderMoneyEvidence({ ...input, document })).toBeNull();
    }
  });

  it('requires coherent exact persisted subtotal, discount and total; never residual transport or other scale', () => {
    for (const d of [{ ...documented, transportMinor: '49' }, { ...documented, discountMinor: '74' },
      { ...documented, subtotalMinor: '1101' }, { ...documented, totalMinor: '1074' },
      { ...documented, currency: 'USD' }, { ...documented, scale: 4 }, { ...documented, taxMinor: '1' },
      { ...documented, subtotalMinor: '01100' }]) {
      expect(buildPveOrderMoneyEvidence({ ...input, documented: d })).toBeNull();
    }
  });

  it('binds persisted line identities and money independent of ordering, never synthesizes missing lines', () => {
    expect(hashPveOrderLines(lines)?.hash).toEqual(hashPveOrderLines([...lines].reverse())?.hash);
    expect(hashPveOrderLines(lines)?.hash).not.toEqual(hashPveOrderLines([{ ...lines[0], productoId: 'p3' }, lines[1]])?.hash);
    expect(hashPveOrderLines([lines[0], lines[0]])).toBeNull();
    expect(hashPveOrderLines([])).toBeNull();
    expect(buildPveOrderMoneyEvidence({ ...input, document: { ...order, items: [] } })).toBeNull();
  });
});
