import { describe, expect, it } from 'vitest';
import { getCrmSchemaContract } from '@/lib/db/__tests__/crm-schema-contract';
import { getModelScope } from '@/lib/db/model-classification';

describe('almacenamiento interno de eventos CRM', () => {
  it('clasifica el outbox por tenant y asegura identidad durable por referencia', () => {
    const modelo = getCrmSchemaContract('EventoLealtadOutbox');
    expect(modelo?.primaryKey?.fields).toEqual(['tenantId', 'id']);
    expect(modelo?.uniqueFields).toContainEqual(['tenantId', 'tipo', 'referenciaId', 'version']);
    expect(modelo?.fields.find((f) => f.name === 'tenant')?.relationFromFields).toEqual(['tenantId']);
    expect(getModelScope('EventoLealtadOutbox')).toBe('scoped');
    expect(modelo?.fields.find((f) => f.name === 'estado')?.default).toBe('RETENIDO');
    expect(modelo?.fields.find((f) => f.name === 'datos')?.type).toBe('Json');
    expect(modelo?.fields.find((f) => f.name === 'simuladoEn')).toMatchObject({
      type: 'DateTime', isRequired: false,
    });
    expect(modelo?.fields.find((f) => f.name === 'destinoSimulado')).toMatchObject({
      type: 'String', isRequired: false,
    });
  });
});
