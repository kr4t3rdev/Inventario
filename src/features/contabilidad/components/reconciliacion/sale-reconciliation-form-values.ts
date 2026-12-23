import type { SaleReconciliationInput } from '../../services/accounting-reconciliation-service';

type Distribution = Omit<SaleReconciliationInput, 'ventaId' | 'idempotencyKey'>;

/** @description The sale balance is functional CUP, not the destination bank amount. */
export function functionalDistributionAmount(distribution: Distribution): number {
  return distribution.moneda === 'CUP' ? distribution.monto : distribution.monto * (distribution.tasaCambio ?? 0);
}

/** @description A field-array identity remains stable while the same draft is retried. */
export function saleDistributionRequest(ventaId: string, distribution: Distribution, fieldId: string): SaleReconciliationInput {
  return {
    ventaId, cuentaId: distribution.cuentaId, tipoPagoId: distribution.tipoPagoId,
    monto: distribution.monto, moneda: distribution.moneda,
    tasaCambio: distribution.moneda === 'CUP' ? undefined : distribution.tasaCambio,
    tasaCambioCuenta: distribution.tasaCambioCuenta,
    idempotencyKey: fieldId, observaciones: distribution.observaciones,
  };
}
