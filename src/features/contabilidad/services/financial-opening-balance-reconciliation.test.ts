import { describe, expect, it } from 'vitest';

import type { FinancialAuxiliaryCheckpointPayloadV3 } from './financial-auxiliary-checkpoint-service';

/**
 * @description Construye una fixture completa y balanceada al corte.
 * @returns {FinancialAuxiliaryCheckpointPayloadV3['auxiliaries']} Evidencia CUP.
 */
function makeBalancedEvidence(): FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'] {
  return {
    bankAccounts: [
      { sourceType: 'BANK_ACCOUNT', functionalAmount: '100', functionalCurrency: 'CUP' },
      { sourceType: 'CAJA_PRINCIPAL_CONTROL_TOTAL', functionalAmount: '0', functionalCurrency: 'CUP' },
    ],
    inventory: [{ sourceType: 'INVENTORY_CONTROL_TOTAL', functionalAmount: '250', functionalCurrency: 'CUP' }],
    receivables: [
      { sourceType: 'RECEIVABLE_CONTROL_TOTAL', functionalAmount: '200', functionalCurrency: 'CUP' },
      { sourceType: 'PRESTAMOS_OTORGADOS_CONTROL_TOTAL', functionalAmount: '30', functionalCurrency: 'CUP' },
      { sourceType: 'ANTICIPOS_PROVEEDORES_CONTROL_TOTAL', functionalAmount: '20', functionalCurrency: 'CUP' },
    ],
    payables: [
      { sourceType: 'PAYABLE_CONTROL_TOTAL', functionalAmount: '100', functionalCurrency: 'CUP' },
      { sourceType: 'ANTICIPOS_CLIENTES_CONTROL_TOTAL', functionalAmount: '15', functionalCurrency: 'CUP' },
    ],
    debt: [{ sourceType: 'DEBT_CONTROL_TOTAL', functionalAmount: '80', functionalCurrency: 'CUP' }],
    capital: [
      { sourceType: 'CAPITAL_CONTROL_TOTAL', functionalAmount: '370', functionalCurrency: 'CUP' },
      { sourceType: 'RESULTADOS_ACUMULADOS_CONTROL_TOTAL', functionalAmount: '25', functionalCurrency: 'CUP' },
      { sourceType: 'RESULTADO_PERIODO_CONTROL_TOTAL', functionalAmount: '10', functionalCurrency: 'CUP' },
    ],
  } as FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'];
}

describe('financial opening balance reconciliation', () => {
  it('carries a posted loss forward as a reduction of equity', async () => {
    const { reconcileFinancialOpeningBalances } = await import(
      './financial-opening-balance-reconciliation'
    );
    const balanced = makeBalancedEvidence();
    const capital = balanced.capital.map((entry) => ({
      ...entry,
      functionalAmount: entry.sourceType === 'CAPITAL_CONTROL_TOTAL' ? '390'
        : entry.sourceType === 'RESULTADO_PERIODO_CONTROL_TOTAL' ? '-10'
          : entry.functionalAmount,
    }));
    expect(reconcileFinancialOpeningBalances({ ...balanced, capital }, 'CUP'))
      .toMatchObject({ currentResult: '-10', equity: '405', difference: '0' });
  });
  it('balances cutoff assets, liabilities and equity from immutable auxiliary evidence', async () => {
    const { reconcileFinancialOpeningBalances } = await import(
      './financial-opening-balance-reconciliation'
    );
    const evidence = makeBalancedEvidence();

    const totals = reconcileFinancialOpeningBalances(evidence, 'CUP');

    expect(totals).toEqual({
      cash: '0',
      bankAccounts: '100',
      inventory: '250',
      receivables: '200',
      loansReceivable: '30',
      supplierAdvances: '20',
      payables: '100',
      customerAdvances: '15',
      externalDebt: '80',
      capital: '370',
      retainedEarnings: '25',
      currentResult: '10',
      assets: '600',
      liabilities: '195',
      equity: '405',
      difference: '0',
    });
  });

  it('rejects foreign balances without functional-currency evidence', async () => {
    const { reconcileFinancialOpeningBalances } = await import(
      './financial-opening-balance-reconciliation'
    );
    const balanced = makeBalancedEvidence();
    const evidence = {
      ...balanced,
      bankAccounts: balanced.bankAccounts.map((entry) => ({
        ...entry, functionalAmount: null,
      })),
    };

    expect(() => reconcileFinancialOpeningBalances(evidence, 'CUP'))
      .toThrow('Moneda funcional o valuación de apertura no verificable');
  });

  it('rejects a cutoff whose equation does not balance', async () => {
    const { reconcileFinancialOpeningBalances } = await import(
      './financial-opening-balance-reconciliation'
    );
    const balanced = makeBalancedEvidence();
    const evidence = {
      ...balanced,
      capital: balanced.capital.map((entry) => entry.sourceType === 'CAPITAL_CONTROL_TOTAL'
        ? { ...entry, functionalAmount: '369' }
        : entry),
    };

    expect(() => reconcileFinancialOpeningBalances(evidence, 'CUP'))
      .toThrow('El balance al corte no cuadra con el libro mayor');
  });
});
