import { expect, it } from 'vitest';
import { getCrmSchemaContract } from '@/lib/db/__tests__/crm-schema-contract';
import { getModelScope } from '@/lib/db/model-classification';
import { getModelPolicy } from '@/features/backups/tenant-backup/model-policy';

const model = (name: string) => getCrmSchemaContract(name);
it('la conversión de cashback exige moneda explícita y conserva snapshot opcional de uso', () => {
  expect(model('ProgramaLealtad')?.fields.find(f => f.name === 'monedaCanje')).toMatchObject({ isRequired: false, type: 'String' });
  const uso = model('CuponUso');
  for (const name of ['cashbackBaseCentavos', 'cashbackRecompensaCentavos', 'cashbackPuntos',
    'cashbackPorcentajeBps', 'cashbackPuntosMinimos', 'cashbackValorCanjeCentavos']) {
    expect(uso?.fields.find(f => f.name === name), name).toMatchObject({ isRequired: false, type: 'Int' });
  }
  expect(uso?.fields.find(f => f.name === 'cashbackPrograma')?.relationFromFields).toEqual(['tenantId', 'cashbackProgramaId']);
  expect(uso?.uniqueFields).toContainEqual(['tenantId', 'usoId']);
});
it('snapshot por línea es durable y scoped por tenant y uso sin depender de precios actuales', () => {
  const linea = model('CuponCashbackLinea');
  expect(linea?.primaryKey?.fields).toEqual(['tenantId', 'usoId', 'ventaItemId']);
  expect(linea?.fields.find(f => f.name === 'uso')?.relationFromFields).toEqual(['tenantId', 'usoId']);
  expect(linea?.fields.find(f => f.name === 'cantidadOriginal')).toMatchObject({ type: 'Int', isRequired: true });
  expect(linea?.fields.find(f => f.name === 'baseElegibleCentavos')).toMatchObject({ type: 'Int', isRequired: true });
  expect(getModelScope('CuponCashbackLinea')).toBe('scoped');
  expect(getModelPolicy('CuponCashbackLinea')).toMatchObject({ kind: 'tenant-direct', ownerPath: 'tenantId' });
});
