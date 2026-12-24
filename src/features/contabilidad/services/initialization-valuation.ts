import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';
import { buildFunctionalValuation } from '@/features/contabilidad-formal/lib/functional-valuation';
import type { InitializationData } from './initialization-contract';

export interface ValuedOpeningAccount {
  index: number;
  numeroCuenta: string;
  nombreCuenta: string;
  moneda: string;
  saldoOriginal: string;
  tasaCambio: number | null;
  montoFuncional: number;
  fxEvidenceFingerprint: string | null;
  sameCurrency: boolean;
}

const EVIDENCE_SOURCE = 'INICIALIZACION_CONTABLE';

/** Una declaración duplicada solo vale cuando ambas tasas son equivalentes. */
export function resolveOpeningRate(moneda: string, funcional: string, mapped?: string, declared?: string): number | undefined {
  if ((mapped !== undefined && declared !== undefined && !new Prisma.Decimal(mapped).eq(declared)) ||
      (moneda === funcional && [mapped, declared].some(rate => rate !== undefined && !new Prisma.Decimal(rate).eq(1)))) {
    throw new ActionError('Las tasas de apertura contradicen la valoración de ' + moneda, 'INITIALIZATION_FX_CONFLICT');
  }
  const rate = mapped ?? declared;
  return rate === undefined ? undefined : Number(rate);
}

/**
 * @description Valora las cuentas de una apertura a la moneda funcional.
 * La tasa sale del mapa por moneda o de la tasa declarada en el origen;
 * si ambas están presentes deben coincidir. Un saldo extranjero sin tasa
 * falla cerrado; un saldo cero no exige tasa ni genera evidencia FX.
 */
export function valueOpeningAccounts(
  input: Pick<InitializationData, 'fechaCorte' | 'monedaFuncional' | 'tasas' | 'cuentas'>,
): ValuedOpeningAccount[] {
  const [year, month, day] = input.fechaCorte.split('-').map(Number);
  const fechaOperacion = new Date(Date.UTC(year, month - 1, day));
  return input.cuentas.map((cuenta, index) => {
    const saldo = Number(cuenta.saldoInicial);
    if (saldo === 0) {
      return {
        index,
        numeroCuenta: cuenta.numeroCuenta,
        nombreCuenta: cuenta.nombreCuenta,
        moneda: cuenta.moneda,
        saldoOriginal: cuenta.saldoInicial,
        tasaCambio: null,
        montoFuncional: 0,
        fxEvidenceFingerprint: null,
        sameCurrency: cuenta.moneda === input.monedaFuncional,
      };
    }
    const rate = resolveOpeningRate(cuenta.moneda, input.monedaFuncional, input.tasas?.[cuenta.moneda], cuenta.origen?.tasaCambio);
    const valuation = buildFunctionalValuation({
      monto: saldo,
      moneda: cuenta.moneda,
      functionalCurrency: input.monedaFuncional,
      tasaCambio: rate,
      fechaOperacion,
      source: EVIDENCE_SOURCE,
    });
    if (valuation.montoConvertido === null && !valuation.sameCurrency) {
      throw new ActionError(
        `Indica la tasa de cambio de ${cuenta.moneda} a ${input.monedaFuncional}`,
        'TASA_CAMBIO_REQUERIDA',
      );
    }
    return {
      index,
      numeroCuenta: cuenta.numeroCuenta,
      nombreCuenta: cuenta.nombreCuenta,
      moneda: cuenta.moneda,
      saldoOriginal: cuenta.saldoInicial,
      tasaCambio: valuation.tasaCambio,
      montoFuncional: valuation.sameCurrency ? saldo : (valuation.montoConvertido ?? 0),
      fxEvidenceFingerprint: valuation.fxEvidenceFingerprint,
      sameCurrency: valuation.sameCurrency,
    };
  });
}
