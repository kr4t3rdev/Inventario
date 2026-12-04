import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));

vi.mock('./verified-inventory-quantities-at-cutoff', () => ({
  readVerifiedInventoryQuantitiesAtCutoffInTransaction: vi.fn().mockResolvedValue([]),
}));
vi.mock('./inventory-ledger-valuation-at-cutoff', () => ({
  readInventoryLedgerValuationAtCutoff: vi.fn().mockResolvedValue({
    accountId: 'inventory', amount: '0', currency: 'CUP',
  }),
}));

import { collectFinancialAuxiliaryEvidence } from './financial-auxiliary-checkpoint-service';

describe('financial auxiliary evidence collector', () => {
	it('orders each source query so repeated checkpoints hash the same evidence', async () => {
		const sources = {
			cuentaBancaria: { findMany: vi.fn().mockResolvedValue([]) },
			stockUbicacion: { findMany: vi.fn().mockResolvedValue([]) },
			compraDocumentoItem: { findMany: vi.fn().mockResolvedValue([]) },
			cuentaPorCobrar: { findMany: vi.fn().mockResolvedValue([]) },
			cuentaPorPagar: { findMany: vi.fn().mockResolvedValue([]) },
			inyeccionCapital: { findMany: vi.fn().mockResolvedValue([]) },
		};

		await collectFinancialAuxiliaryEvidence({
			client: sources as never,
			tenantId: 'tenant-1',
			cutoffAt: new Date('2026-04-01T00:00:00.000Z'),
			functionalCurrency: 'CUP',
		});

		expect(sources.cuentaBancaria.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { cuentaId: 'asc' } }));
		expect(sources.cuentaPorCobrar.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' } }));
		expect(sources.cuentaPorPagar.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { cuentaPorPagarId: 'asc' } }));
		expect(sources.inyeccionCapital.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' } }));
	});
});
