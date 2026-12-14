import { expect, it } from 'vitest';
import { Prisma } from '@/generated/prisma';
import { getModelScope } from '@/lib/db/model-classification';

it('identidad durable por tenant/destino/evento, lease y estados sin payload ni secretos', () => {
  const model = Prisma.dmmf.datamodel.models.find(m => m.name === 'EntregaWebhookCrm');
  expect(model?.primaryKey?.fields).toEqual(['tenantId', 'id']);
  expect(model?.uniqueFields).toContainEqual(['tenantId', 'destinoId', 'eventoId']);
  expect(model?.fields.find(f => f.name === 'destino')?.relationFromFields).toEqual(['tenantId', 'destinoId']);
  expect(model?.fields.find(f => f.name === 'evento')?.relationFromFields).toEqual(['tenantId', 'eventoId']);
  expect(model?.fields.find(f => f.name === 'estado')?.default).toBe('PENDIENTE');
  expect(model?.fields.find(f => f.name === 'intentos')?.default).toBe(0);
  expect(model?.fields.find(f => f.name === 'leaseVence')?.isRequired).toBe(false);
  expect(model?.fields.some(f => ['cuerpo','secreto','respuesta'].includes(f.name))).toBe(false);
  expect(getModelScope('EntregaWebhookCrm')).toBe('scoped');
});
