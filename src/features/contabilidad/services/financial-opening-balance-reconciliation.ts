import { Prisma } from '@/generated/prisma/client';

import type { FinancialAuxiliaryCheckpointPayloadV3 } from './financial-auxiliary-checkpoint-service';

const Decimal = Prisma.Decimal.clone({ precision: 80 });

type AuxiliaryGroups = FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'];

const REQUIRED_SOURCE_TYPES = {
  cash: ['CAJA_PRINCIPAL_CONTROL_TOTAL'],
  receivables: [
    'RECEIVABLE_CONTROL_TOTAL',
    'PRESTAMOS_OTORGADOS_CONTROL_TOTAL',
    'ANTICIPOS_PROVEEDORES_CONTROL_TOTAL',
  ],
  payables: ['PAYABLE_CONTROL_TOTAL', 'ANTICIPOS_CLIENTES_CONTROL_TOTAL'],
  debt: ['DEBT_CONTROL_TOTAL'],
  capital: [
    'CAPITAL_CONTROL_TOTAL',
    'RESULTADOS_ACUMULADOS_CONTROL_TOTAL',
    'RESULTADO_PERIODO_CONTROL_TOTAL',
  ],
} as const;

export interface FinancialOpeningBalanceTotals {
  cash: string;
  bankAccounts: string;
  inventory: string;
  receivables: string;
  loansReceivable: string;
  supplierAdvances: string;
  payables: string;
  customerAdvances: string;
  externalDebt: string;
  capital: string;
  retainedEarnings: string;
  currentResult: string;
  assets: string;
  liabilities: string;
  equity: string;
  difference: string;
}

/**
 * @description Suma y reconcilia los saldos auxiliares funcionales al corte.
 * @param auxiliaries - Evidencia inmutable reconstruida por los lectores al corte.
 * @param functionalCurrency - Moneda funcional del tenant.
 * @returns Totales por rubro únicamente si la ecuación contable balancea.
 */
export function reconcileFinancialOpeningBalances(
  auxiliaries: AuxiliaryGroups,
  functionalCurrency: string,
): FinancialOpeningBalanceTotals {
  const currency = functionalCurrency.trim().toUpperCase();
  if (!/^[A-Z]{3,8}$/.test(currency) || !auxiliaries || typeof auxiliaries !== 'object') {
    throw new Error('Moneda funcional o valuación de apertura no verificable');
  }

  const total = (
    entries: AuxiliaryGroups[keyof AuxiliaryGroups],
    allowsLoss = false,
  ): InstanceType<typeof Decimal> => {
    if (!Array.isArray(entries)) {
      throw new Error('Moneda funcional o valuación de apertura no verificable');
    }
    return entries.reduce((sum, entry) => {
      if (entry.functionalCurrency !== currency || entry.functionalAmount === null) {
        throw new Error('Moneda funcional o valuación de apertura no verificable');
      }
      let amount: InstanceType<typeof Decimal>;
      try {
        amount = new Decimal(entry.functionalAmount);
      } catch {
        throw new Error('Moneda funcional o valuación de apertura no verificable');
      }
      if (!amount.isFinite() || (!allowsLoss && amount.lt(0))) {
        throw new Error('Moneda funcional o valuación de apertura no verificable');
      }
      return sum.add(amount);
    }, new Decimal(0));
  };
  const roleTotal = (
    groupName: keyof typeof REQUIRED_SOURCE_TYPES,
    entries: AuxiliaryGroups[keyof AuxiliaryGroups],
    sourceType: (typeof REQUIRED_SOURCE_TYPES)[keyof typeof REQUIRED_SOURCE_TYPES][number],
  ) => {
    const matches = entries.filter((entry) => entry.sourceType === sourceType);
    const requiredCount = REQUIRED_SOURCE_TYPES[groupName].filter((type) => type === sourceType).length;
    if (matches.length !== requiredCount) {
      throw new Error('La evidencia auxiliar de apertura está incompleta');
    }
    const allowsLoss = sourceType === 'RESULTADOS_ACUMULADOS_CONTROL_TOTAL' ||
      sourceType === 'RESULTADO_PERIODO_CONTROL_TOTAL';
    return total(matches, allowsLoss).toFixed();
  };

  if (auxiliaries.inventory.length !== 1) {
    throw new Error('La evidencia auxiliar de apertura está incompleta');
  }
  const bankAccounts = total(auxiliaries.bankAccounts.filter(
    (entry) => entry.sourceType === 'BANK_ACCOUNT',
  ));
  const cash = roleTotal('cash', auxiliaries.bankAccounts, 'CAJA_PRINCIPAL_CONTROL_TOTAL');
  const inventory = total(auxiliaries.inventory);
  const receivables = roleTotal(
    'receivables', auxiliaries.receivables, 'RECEIVABLE_CONTROL_TOTAL',
  );
  const loansReceivable = roleTotal(
    'receivables', auxiliaries.receivables, 'PRESTAMOS_OTORGADOS_CONTROL_TOTAL',
  );
  const supplierAdvances = roleTotal(
    'receivables', auxiliaries.receivables, 'ANTICIPOS_PROVEEDORES_CONTROL_TOTAL',
  );
  const payables = roleTotal('payables', auxiliaries.payables, 'PAYABLE_CONTROL_TOTAL');
  const customerAdvances = roleTotal(
    'payables', auxiliaries.payables, 'ANTICIPOS_CLIENTES_CONTROL_TOTAL',
  );
  const externalDebt = roleTotal('debt', auxiliaries.debt, 'DEBT_CONTROL_TOTAL');
  const capital = roleTotal('capital', auxiliaries.capital, 'CAPITAL_CONTROL_TOTAL');
  const retainedEarnings = roleTotal(
    'capital', auxiliaries.capital, 'RESULTADOS_ACUMULADOS_CONTROL_TOTAL',
  );
  const currentResult = roleTotal(
    'capital', auxiliaries.capital, 'RESULTADO_PERIODO_CONTROL_TOTAL',
  );
  const assetTotal = new Decimal(cash).add(bankAccounts).add(inventory).add(receivables)
    .add(loansReceivable).add(supplierAdvances);
  const liabilityTotal = new Decimal(payables).add(customerAdvances).add(externalDebt);
  const equityTotal = new Decimal(capital).add(retainedEarnings).add(currentResult);
  const difference = assetTotal.minus(liabilityTotal).minus(equityTotal);
  if (!difference.isZero()) {
    throw new Error('El balance al corte no cuadra con el libro mayor');
  }

  return {
    cash,
    bankAccounts: bankAccounts.toFixed(),
    inventory: inventory.toFixed(),
    receivables,
    loansReceivable,
    supplierAdvances,
    payables,
    customerAdvances,
    externalDebt,
    capital,
    retainedEarnings,
    currentResult,
    assets: assetTotal.toFixed(),
    liabilities: liabilityTotal.toFixed(),
    equity: equityTotal.toFixed(),
    difference: difference.toFixed(),
  };
}
