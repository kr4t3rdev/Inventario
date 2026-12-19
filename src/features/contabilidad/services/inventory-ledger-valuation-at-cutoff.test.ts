import { describe, expect, it, vi } from 'vitest';

import { readInventoryLedgerValuationAtCutoff } from './inventory-ledger-valuation-at-cutoff';

const cutoff = new Date('2026-12-01T05:00:00Z');
const scope = { tenantId: 'tenant', cutoff };
const role = { cuentaId: 'inventory', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } };
const policy = { functionalCurrencyCode: 'CUP' };

describe('inventory ledger valuation at cutoff', () => {
  it('reads accounting amounts before the exclusive cutoff, including reversed originals', async () => {
    const aggregate = vi.fn().mockResolvedValue({ _sum: { debe: '250', haber: '75' } });
    const db = {
      tenantAccountingPolicy: { findUnique: vi.fn().mockResolvedValue(policy) },
      cuentaRolTenant: { findUnique: vi.fn().mockResolvedValue(role) },
      asientoLinea: { aggregate },
    };
    await expect(readInventoryLedgerValuationAtCutoff(db as never, scope))
      .resolves.toEqual({ accountId: 'inventory', currency: 'CUP', amount: '175' });
    expect(aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId: 'tenant', cuentaId: 'inventory', cuenta: { tenantId: 'tenant' },
        asiento: { tenantId: 'tenant', fecha: { lt: cutoff },
          OR: [{ estado: 'CONTABILIZADO' }, { estado: 'ANULADO', revertidoPorId: { not: null } }] },
      },
    }));
  });

  it('rejects an unconfigured role or a negative inventory balance', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const db = {
      tenantAccountingPolicy: { findUnique: vi.fn().mockResolvedValue(policy) },
      cuentaRolTenant: { findUnique },
      asientoLinea: { aggregate: vi.fn().mockResolvedValue({ _sum: { debe: '0', haber: '75' } }) },
    };
    await expect(readInventoryLedgerValuationAtCutoff(db as never, scope)).rejects.toThrow('Valor del inventario');
    findUnique.mockResolvedValue(role);
    await expect(readInventoryLedgerValuationAtCutoff(db as never, scope)).rejects.toThrow('Valor del inventario');
  });
});
