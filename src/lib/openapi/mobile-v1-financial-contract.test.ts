import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadMobileV1Contract } from '@/lib/openapi/contract-guards';

/**
 * @description Forma del contrato que estos tests recorren.
 *
 * `OpenApiContract` declara `components` como `Record<string, unknown>`, de modo
 * que el acceso profundo a paths/responses/schemas no es tipable desde ahi. El
 * contrato se decodifica desde un JSON ya versionado y cacheado, asi que la
 * forma se declara una sola vez y cada acceso conserva su cast explicito.
 */
interface FinancialContractSections {
  paths: Record<string, Record<string, any>>;
  components: { schemas: Record<string, any> };
}

let cachedContract: Promise<FinancialContractSections> | null = null;

/**
 * @description Carga el contrato una vez por archivo de test.
 * @returns {Promise<FinancialContractSections>} Secciones tipadas del contrato.
 */
function loadContract(): Promise<FinancialContractSections> {
  cachedContract ??= loadMobileV1Contract() as unknown as Promise<FinancialContractSections>;
  return cachedContract;
}

/**
 * Paridad de los contratos financieros sensibles de mobile v1 con el servicio real.
 *
 * Fase 1 del plan de reconciliación OpenAPI: los schemas de request deben aceptar
 * exactamente lo que valida el servicio (Zod) y los de response deben describir lo
 * que la ruta realmente retorna. Los campos de idempotencia solo se publican cuando
 * existe implementación respaldada en main.
 */
describe('mobile v1 financial contract parity', () => {
  it('alinea CapitalInjectionCreateRequest con el schema del servicio', async () => {
    const contract = await loadContract();
    const schema = contract.components.schemas.CapitalInjectionCreateRequest;

    expect(schema.properties).toEqual({
      montoRecibido: { type: 'number', exclusiveMinimum: 0 },
      moneda: { type: 'string', default: 'CUP', minLength: 1 },
      tipo: { type: 'string', enum: ['CAPITAL_SOCIAL', 'DEUDA_EXTERNA'] },
      cuentaId: { type: 'string', minLength: 1 },
      descripcion: { type: 'string', minLength: 1 },
      socio: { type: 'string', minLength: 1 },
      entidadPrestamista: { type: 'string', minLength: 1 },
      tasaInteres: { type: 'number', minimum: 0 },
      plazoMeses: { type: 'integer', exclusiveMinimum: 0 },
      fechaInicioPago: { type: 'string', format: 'date-time' },
      fechaOperacion: { type: 'string', format: 'date-time' },
    });
    expect(schema.required).toEqual(['montoRecibido', 'tipo', 'cuentaId']);
    expect(schema.additionalProperties).toBe(false);
  });

  it('describe la respuesta real del alta de capital (fila de InyeccionCapital)', async () => {
    const contract = await loadContract();
    const response = contract.paths['/accounting/capital-injections'].post.responses['200']
      .content['application/json'].schema as { $ref: string };
    const schema = contract.components.schemas[path.posix.basename(response.$ref)];

    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining([
      'id', 'tenantId', 'tipo', 'montoRecibido', 'moneda', 'tasaInteres', 'montoInteres',
      'montoTotalDeuda', 'saldoPendiente', 'plazoMeses', 'fechaInicioPago', 'socio',
      'entidadPrestamista', 'cuentaId', 'estado', 'descripcion', 'fechaRegistro',
      'createdAt', 'updatedAt',
    ]));
    expect(schema.properties.montoRecibido.type).toBe('string');
    expect(schema.required).toEqual(expect.arrayContaining([
      'id', 'tipo', 'montoRecibido', 'moneda', 'cuentaId', 'fechaRegistro',
    ]));
    expect(Object.keys(schema.properties)).not.toContain('inyeccionId');
    expect(Object.keys(schema.properties)).not.toContain('cuentaBancariaId');
  });

  it('alinea BankAdjustmentRequest con el schema del servicio', async () => {
    const contract = await loadContract();
    const schema = contract.components.schemas.BankAdjustmentRequest;

    expect(schema.properties.monto).toEqual({ type: 'number', exclusiveMinimum: 0 });
    expect(schema.properties.tasaCambio).toEqual({ type: 'number', exclusiveMinimum: 0 });
    expect(schema.properties.fechaOperacion).toEqual({ type: 'string', format: 'date-time' });
    expect(schema.properties.moneda).toEqual({ type: 'string', default: 'CUP', minLength: 1 });
    expect(schema.required).toEqual(['cuentaId', 'tipo', 'monto', 'descripcion', 'motivo']);
    expect(schema.additionalProperties).toBe(false);
  });

  it('describe el envelope real del alta de ajuste bancario', async () => {
    const contract = await loadContract();
    const response = contract.paths['/accounting/bank-adjustments'].post.responses['200']
      .content['application/json'].schema as { $ref: string };
    const schema = contract.components.schemas[path.posix.basename(response.$ref)];

    expect(Object.keys(schema.properties)).toEqual([
      'ajuste', 'saldoAnterior', 'saldoNuevo', 'advertenciaSaldoNegativo', 'message',
    ]);
    expect(schema.required).toEqual([
      'ajuste', 'saldoAnterior', 'saldoNuevo', 'advertenciaSaldoNegativo', 'message',
    ]);
    const ajusteRef = schema.properties.ajuste.$ref as string;
    const ajuste = contract.components.schemas[path.posix.basename(ajusteRef)];
    expect(Object.keys(ajuste.properties)).toEqual(expect.arrayContaining([
      'ajusteId', 'tenantId', 'cuentaId', 'tipo', 'monto', 'moneda', 'tasaCambio',
      'montoConvertido', 'descripcion', 'motivo', 'realizadoPor', 'fechaOperacion',
      'createdAt', 'updatedAt',
    ]));
    expect(ajuste.properties.monto.type).toBe('string');
  });

  it('solo publica idempotencyKey donde main tiene implementación respaldada', async () => {
    const contract = await loadContract();

    for (const name of [
      'CapitalInjectionCreateRequest',
      'CashLoanCreateRequest',
      'CashDebtCreateRequest',
      'CashPaymentRequest',
      'ServiceReconciliationRequest',
    ]) {
      const schema = contract.components.schemas[name];
      expect(Object.keys(schema.properties), name).not.toContain('idempotencyKey');
    }

    const adjustment = contract.components.schemas.BankAdjustmentRequest;
    const transfer = contract.components.schemas.BankTransferCreateRequest;
    const payment = contract.components.schemas.CapitalPaymentRequest;
    const key = { type: 'string', minLength: 1, maxLength: 64 };
    expect(adjustment.properties.idempotencyKey).toEqual(key);
    expect(adjustment.properties.confirmarSaldoNegativo.type).toBe('boolean');
    expect(adjustment.required).not.toContain('idempotencyKey');
    expect(transfer.properties.idempotencyKey).toMatchObject(key);
    expect(transfer.required).toContain('idempotencyKey');
    expect(payment.properties.idempotencyKey).toEqual(key);
    expect(payment.properties.monto).toEqual({ type: 'number', exclusiveMinimum: 0 });
    expect(payment.required).not.toContain('idempotencyKey'); // also accepted via header
    for (const route of ['/accounting/bank-adjustments', '/accounting/capital-injections/{id}/payments']) {
      const post = contract.paths[route].post;
      expect(post.parameters).toContainEqual(expect.objectContaining({
        name: 'Idempotency-Key', in: 'header', required: false, schema: key,
      }));
      expect(Object.keys(post.responses)).toEqual(expect.arrayContaining(['403', '409']));
    }

    const anticipos = contract.components.schemas
      .AccountingAdvancesIdEjecutarPostRequest;
    expect(Object.keys(anticipos.properties)).toContain('idempotencyKey');
    const sale = contract.components.schemas.SaleReconciliationRequest;
    expect(sale.required).toContain('idempotencyKey');
    expect(Object.keys(sale.properties)).toEqual(expect.arrayContaining(['tasaCambio','tasaCambioCuenta']));
    const result = contract.components.schemas.PostAccountingReconciliationSalesResponse;
    expect(Object.keys(result.properties)).toEqual(expect.arrayContaining(['montoCuenta','monedaCuenta']));

  });

  it('cierra los request schemas de units que el merge dejó abiertos', async () => {
    const contract = await loadContract();
    const create = contract.paths['/units/create'].post.requestBody
      .content['application/json'].schema;
    const update = contract.paths['/units/{id}'].put.requestBody
      .content['application/json'].schema;

    expect(create.additionalProperties).toBe(false);
    expect(update.additionalProperties).toBe(false);
  });
});
