import { expect, it } from 'vitest';
import { getCrmSchemaContract } from '@/lib/db/__tests__/crm-schema-contract';
import { getModelScope } from '@/lib/db/model-classification';

it('el destino D4 requiere identidad del tenant y aprobación explícita, nunca consume secreto legacy', () => {
  const model = getCrmSchemaContract('DestinoWebhookCrm');
  expect(model?.primaryKey?.fields).toEqual(['tenantId', 'destinoId']);
  expect(model?.fields.find(f => f.name === 'tenant')?.relationFromFields).toEqual(['tenantId']);
  expect(model?.fields.find(f => f.name === 'activo')?.default).toBe(false);
  expect(model?.fields.find(f => f.name === 'secretRef')?.type).toBe('String');
  expect(model?.fields.find(f => f.name === 'secreto')).toBeUndefined();
  expect(model?.fields.find(f => f.name === 'aprobadoEn')?.isRequired).toBe(false);
  expect(getModelScope('DestinoWebhookCrm')).toBe('scoped');
});
