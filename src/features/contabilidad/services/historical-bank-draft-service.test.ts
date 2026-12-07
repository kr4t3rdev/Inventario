import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $executeRaw: vi.fn(),
  periodoContable: { findFirst: vi.fn() }, tenant: { findUnique: vi.fn() },
  cuentaBancaria: { findFirst: vi.fn(), findMany: vi.fn() },
  cuentaRolTenant: { findFirst: vi.fn() }, tenantAccountingPolicy: { findUnique: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ default: db, prisma: db }));
vi.mock('./accounting-tenant-lock-service', () => ({ acquireAccountingTenantLock: vi.fn() }));
import { acquireAccountingTenantLock } from './accounting-tenant-lock-service';
import { createHistoricalBankDraft } from './historical-bank-draft-service';

const user = { userId: 'actor', tenantId: 'tenant', tenantRole: 'manager', permissions: new Set(['financiero.apertura.aprobar']) } as never;
const evidence = { tenantId: 'tenant', accountId: 'bank', cutoff: '2026-02-01T00:00:00.000Z', currency: 'USD', amount: '123.00', sources: [{ name: 'Extracto', sha256: 'a'.repeat(64) }], limitation: 'Declarado por operador' };
const input = { periodId: 'period', evidence, zone: 'America/Havana', reason: 'Reconstrucción histórica' };
const bank = { cuentaId: 'bank', moneda: 'USD', createdAt: new Date('2025-01-01T00:00:00.000Z'), cuentaContableInicialId: 'ledger', cuentaContableInicial: { tipo: 'ACTIVO', naturaleza: 'DEUDORA', activa: true, aceptaMovimiento: true } };

describe('createHistoricalBankDraft', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.$transaction.mockImplementation(async (fn) => fn(db));
    db.periodoContable.findFirst.mockResolvedValue({ tipo: 'MENSUAL', fechaInicio: new Date('2026-01-01T00:00:00.000Z'), fechaFin: new Date('2026-01-31T23:59:59.999Z') });
    db.tenantAccountingPolicy.findUnique.mockResolvedValue({ functionalCurrencyCode: 'USD' });
    db.tenant.findUnique.mockResolvedValue({ contabilidadTimezone: 'America/Havana' });
    db.cuentaBancaria.findFirst.mockResolvedValue(bank);
    db.cuentaBancaria.findMany.mockResolvedValue([bank]);
    db.cuentaRolTenant.findFirst.mockResolvedValue(null);
    db.$executeRaw.mockResolvedValue(1);
  });
  it('persists only a pending declaration using server identity and transaction lock', async () => {
    const result = await createHistoricalBankDraft(user, input);
    expect(result.status).toBe('PENDIENTE');
    expect(acquireAccountingTenantLock).toHaveBeenCalledWith(db, 'tenant');
    expect(vi.mocked(acquireAccountingTenantLock).mock.invocationCallOrder[0]).toBeLessThan(db.cuentaBancaria.findFirst.mock.invocationCallOrder[0]);
    expect(db.periodoContable.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant', estado: 'APROBADO' }) }));
    expect(db.$executeRaw).toHaveBeenCalledOnce();
    const values = db.$executeRaw.mock.calls[0].slice(1);
    expect(values).toEqual(expect.arrayContaining(['tenant', 'period', 'bank', 'ledger', 'USD', 'actor', 'PENDIENTE']));
    expect(db.cuentaBancaria.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant', cuentaId: 'bank' } }));
    expect(result.evidence.status).toBe('DECLARADO');
    expect(result.declarationHash).toMatch(/^[a-f0-9]{64}$/);
    const persisted = JSON.parse(values.find((value: unknown) => typeof value === 'string' && value.startsWith('{')));
    expect(persisted.context).toMatchObject({ periodId: 'period', ledgerId: 'ledger', zone: 'America/Havana', reason: input.reason });
    expect(persisted.declarationHash).toBe(result.declarationHash);
  });
  it.each([
    ['tenant', { ...input, evidence: { ...evidence, tenantId: 'other' } }],
    ['currency', { ...input, evidence: { ...evidence, currency: 'EUR' } }],
    ['cutoff', { ...input, evidence: { ...evidence, cutoff: '2026-03-01T00:00:00.000Z' } }],
    ['zone', { ...input, zone: 'UTC' }],
  ])('rejects mismatched %s before persistence', async (_name, value) => {
    await expect(createHistoricalBankDraft(user, value)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects a missing tenant-owned approved period', async () => {
    db.periodoContable.findFirst.mockResolvedValue(null);
    await expect(createHistoricalBankDraft(user, input)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects a ledger account shared by another bank account', async () => {
    db.cuentaBancaria.findMany.mockResolvedValue([bank, { ...bank, cuentaId: 'other' }]);
    await expect(createHistoricalBankDraft(user, input)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects a cutoff in the future even if the period is approved', async () => {
    db.periodoContable.findFirst.mockResolvedValue({ fechaFin: new Date('2999-01-31T23:59:59.999Z') });
    await expect(createHistoricalBankDraft(user, { ...input, evidence: { ...evidence, cutoff: '2999-02-01T00:00:00.000Z' } })).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects shared accounting roles', async () => {
    db.cuentaRolTenant.findFirst.mockResolvedValue({ cuentaRolId: 'role' });
    await expect(createHistoricalBankDraft(user, input)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('supports legacy monthly period end at midnight of the last day', async () => {
    db.periodoContable.findFirst.mockResolvedValue({ tipo: 'MENSUAL', fechaInicio: new Date('2026-01-01T00:00:00.000Z'), fechaFin: new Date('2026-01-31T00:00:00.000Z') });
    await expect(createHistoricalBankDraft(user, input)).resolves.toMatchObject({ status: 'PENDIENTE' });
  });
  it('rejects non-functional currency and accounts created after cutoff', async () => {
    db.tenantAccountingPolicy.findUnique.mockResolvedValue({ functionalCurrencyCode: 'EUR' });
    await expect(createHistoricalBankDraft(user, input)).rejects.toThrow();
    db.tenantAccountingPolicy.findUnique.mockResolvedValue({ functionalCurrencyCode: 'USD' });
    db.cuentaBancaria.findFirst.mockResolvedValue({ ...bank, createdAt: new Date('2026-03-01T00:00:00Z') });
    await expect(createHistoricalBankDraft(user, input)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects users without the accounting approval permission', async () => {
    await expect(createHistoricalBankDraft({ userId: 'actor', tenantId: 'tenant', tenantRole: 'manager', permissions: new Set() } as never, input)).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects oversized or unexpected untrusted fields', async () => {
    await expect(createHistoricalBankDraft(user, { ...input, reason: 'x'.repeat(2001) })).rejects.toThrow();
    await expect(createHistoricalBankDraft(user, { ...input, actorId: 'forged' } as never)).rejects.toThrow();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('rejects an unauthenticated actor', async () => {
    await expect(createHistoricalBankDraft({ tenantId: 'tenant', tenantRole: 'manager', permissions: new Set(['financiero.apertura.aprobar']) } as never, input)).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
