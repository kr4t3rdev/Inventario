import { expect, it } from 'vitest';
import { Prisma } from '@/generated/prisma';
import { getModelScope } from '@/lib/db/model-classification';

it('cursor durable por empresa y registro por jornada e intento sin datos de clientes', () => {
  const cursor = Prisma.dmmf.datamodel.models.find(m => m.name === 'AnalyticsCronCursor');
  const historial = Prisma.dmmf.datamodel.models.find(m => m.name === 'AnalyticsCronEjecucion');
  expect(cursor?.fields.find(f => f.name === 'tenantId')?.isId).toBe(true);
  expect(cursor?.fields.find(f => f.name === 'estado')?.default).toBe('PENDIENTE');
  expect(cursor?.fields.find(f => f.name === 'leaseVence')?.isRequired).toBe(false);
  expect(cursor?.fields.find(f => f.name === 'alertaPendiente')?.default).toBe(false);
  expect(historial?.primaryKey?.fields).toEqual(['tenantId', 'jornada', 'intento']);
  expect(historial?.fields.some(f => ['clienteId','error','payload','secret'].includes(f.name))).toBe(false);
  for (const model of ['AnalyticsCronCursor','AnalyticsCronEjecucion']) expect(getModelScope(model as never)).toBe('scoped');
});
