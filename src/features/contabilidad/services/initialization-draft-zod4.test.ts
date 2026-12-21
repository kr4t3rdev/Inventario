import { describe, expect, it } from 'vitest';
import { initializationDraftContract } from './initialization-contract';

describe('contrato de borrador de inicialización en Zod 4', () => {
  const base = { idempotencyKey: 'borrador-1' };

  it('permite filas incompletas en las cuatro secciones', () => {
    expect(initializationDraftContract.safeParse({
      ...base,
      cuentas: [{}],
      inventario: [{}],
      cuentasPorCobrar: [{}],
      cuentasPorPagar: [{}],
    }).success).toBe(true);
  });

  it.each(['cuentas', 'inventario', 'cuentasPorCobrar', 'cuentasPorPagar'])(
    'rechaza campos desconocidos en %s',
    (section) => {
      expect(initializationDraftContract.safeParse({
        ...base,
        [section]: [{ desconocido: true }],
      }).success).toBe(false);
    },
  );

  it('mantiene las reglas del origen cuando se proporciona', () => {
    const parse = (origen: unknown) => initializationDraftContract.safeParse({
      ...base,
      cuentas: [{ origen }],
    });

    expect(parse({}).success).toBe(false);
    expect(parse({ tipo: 'ANTICIPO', tercero: 'Cliente' }).success).toBe(false);
    expect(parse({ tipo: 'CAPITAL_SOCIAL', tercero: 'Socio' }).success).toBe(true);
    expect(parse({ tipo: 'CAPITAL_SOCIAL', tercero: 'Socio', extra: true }).success).toBe(false);
  });

  it('mantiene normalización y validación de campos presentes', () => {
    const result = initializationDraftContract.safeParse({
      ...base,
      inventario: [{ moneda: ' cup ', cantidad: '004' }],
      cuentasPorPagar: [{ saldo: '001.5000' }],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.inventario?.[0]).toMatchObject({ moneda: 'CUP', cantidad: '4' });
      expect(result.data.cuentasPorPagar?.[0].saldo).toBe('1.5');
    }
    expect(initializationDraftContract.safeParse({
      ...base,
      cuentasPorCobrar: [{ saldo: '0' }],
    }).success).toBe(false);
  });

  it('rechaza cuentas duplicadas y exceso de filas', () => {
    expect(initializationDraftContract.safeParse({
      ...base,
      cuentas: [{ numeroCuenta: '123' }, { numeroCuenta: '123' }],
    }).success).toBe(false);
    expect(initializationDraftContract.safeParse({
      ...base,
      cuentas: Array.from({ length: 101 }, () => ({})),
    }).success).toBe(false);
  });
});
