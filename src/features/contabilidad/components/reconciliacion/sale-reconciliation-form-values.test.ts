import { describe, expect, it } from 'vitest';
import { functionalDistributionAmount, saleDistributionRequest } from './sale-reconciliation-form-values';

describe('reconciliation draft values', () => {
  it('retains one retry key and independent account and functional rates', () => {
    const distribution = { cuentaId: 'account', tipoPagoId: 'payment', monto: 10,
      moneda: 'USD', tasaCambio: 100, tasaCambioCuenta: 0.9 };
    const call = saleDistributionRequest('sale', distribution, 'draft-field-uuid');
    expect(call).toMatchObject({ tasaCambio: 100, tasaCambioCuenta: 0.9, idempotencyKey: 'draft-field-uuid' });
    expect(saleDistributionRequest('sale', distribution, 'draft-field-uuid')).toEqual(call);
    expect(functionalDistributionAmount(distribution)).toBe(1000);
  });

  it('does not treat the destination conversion as the sale conversion for CUP', () => {
    const distribution = { cuentaId: 'account', tipoPagoId: 'payment', monto: 1000, moneda: 'CUP', tasaCambioCuenta: 0.1 };
    expect(functionalDistributionAmount(distribution)).toBe(1000);
    expect(saleDistributionRequest('sale',distribution,'draft').tasaCambio).toBeUndefined();
  });
});
