import { quoteCashObligationOutstanding } from '@/features/contabilidad-formal/lib/cash-obligation-payment-allocation';
import { ActionError } from '@/lib/server-actions';

interface PersistedObligation {
  estado: string;
  cashInterestPolicyVersion: unknown;
  cashInterestGrantDate: unknown;
  cashInterestMaturityDate: unknown;
  cashInterestAccruedThroughDate: unknown;
  cashInterestPrincipalRemaining: unknown;
  ordinaryAnnualRate: unknown;
  moratoryAnnualRate: unknown;
  cashInterestOrdinaryCarry: unknown;
  cashInterestMoratoryCarry: unknown;
}

export function getCashPaymentQuote(row: PersistedObligation, date = new Date()) {
  if (row.estado === 'PAGADO' || row.estado === 'CANCELADO') {
    throw new ActionError('La obligación no admite más pagos', 'VALIDATION_ERROR');
  }
  const quote = quoteCashObligationOutstanding({ paymentDate: date, obligation: {
    policyVersion: row.cashInterestPolicyVersion,
    grantDate: row.cashInterestGrantDate,
    maturityDate: row.cashInterestMaturityDate,
    accruedThroughDate: row.cashInterestAccruedThroughDate,
    principalRemaining: row.cashInterestPrincipalRemaining,
    ordinaryAnnualRate: row.ordinaryAnnualRate,
    moratoryAnnualRate: row.moratoryAnnualRate,
    ordinaryCarry: row.cashInterestOrdinaryCarry,
    moratoryCarry: row.cashInterestMoratoryCarry,
  } });
  return { amount: quote.amount.toNumber(), date: quote.date };
}
