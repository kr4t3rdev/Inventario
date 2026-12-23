import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documenta las métricas realmente expuestas y no inventa series', () => {
  const doc = readFileSync('docs/modules/crm-fidelizacion/dashboard-kpis.md', 'utf8');
  const components = ['analitica-fidelizacion', 'clientes-riesgo-clv'].map(name =>
    readFileSync('src/features/cliente-analytics/components/' + name + '.tsx', 'utf8')).join('\n');
  for (const [label, action] of [
    ['Distribución RFM', 'getSegmentoDistribucionAction'],
    ['Cohortes', 'getCohortesAction'],
    ['CLV histórico', 'getTopClientesCLVAction'],
    ['Riesgo estimado de abandono', 'getClientesChurnRiskAction'],
  ]) {
    expect(components).toContain('titulo="' + label + '"');
    expect(components).toContain(action);
    expect(doc).toContain('**' + label + '**');
    expect(doc).toContain(action);
  }
  expect(doc).toContain('0–100');
  expect(doc).toContain('Sin dato observable');
  expect(doc).toContain('unidades monetarias');
  expect(doc).toContain('FEATURE_DISABLED');
});


it('retira ejemplos y nombres de APIs inexistentes del dashboard legacy', () => {
  const doc = readFileSync('docs/modules/crm-fidelizacion/dashboard-kpis.md', 'utf8');
  expect(doc).not.toContain('getRFMDistributionAction');
  expect(doc).not.toContain('getTierDistributionAction');
  expect(doc).not.toContain('getCLVDistributionAction');
  expect(doc).toContain('no divide en buckets');
});
