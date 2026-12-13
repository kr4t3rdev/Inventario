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
