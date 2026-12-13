import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const doc = readFileSync('docs/modules/crm-fidelizacion/api-reference.md', 'utf8');
const named: Array<{ file: string; action: string }> = [];
let file = '';
for (const line of doc.split('\n')) {
  const source = /^Archivo: `([^`]+)`/.exec(line);
  if (line.startsWith('## ')) file = '';
  if (source) file = source[1];
  const row = /^\| `([A-Za-z0-9_]+Action)` \|/.exec(line);
  if (row) named.push({ file, action: row[1] });
}

it('toda fila de API auditada declara su export de origen', () => {
  expect(named.length).toBeGreaterThanOrEqual(20);
  expect(new Set(named.map(row => row.action)).size).toBe(named.length);
  for (const { file, action } of named) {
    expect(file).toMatch(/^src\/features\/.+\/actions(?:-observabilidad)?\.ts$/);
    expect(readFileSync(file, 'utf8')).toContain('export const ' + action + ' =');
  }
  for (const action of ['getSegmentosDeClienteAction', 'actualizarPerfilCdpAction', 'getHistorialPuntosAction',
    'cotizarCuponPosAction', 'getCohortesAction', 'getClientesChurnRiskAction', 'getEstadoAutomatizacionAction',
    'getEjecucionesTriggerAction', 'getChurnTrendAction']) {
    expect(named.map(row => row.action)).toContain(action);
  }
});

it('contrasta REST y restricciones, sin atribuir endpoints a actions', () => {
  for (const [method, route] of [
    ['POST', '/api/ventas/punto-venta/ventas'],
    ['GET', '/api/cron/fidelizacion-analytics'],
  ]) {
    expect(doc).toContain(method + ' ' + route);
    expect(readFileSync('src/app' + route + '/route.ts', 'utf8')).toMatch(new RegExp('export (async function|const) ' + method + '\\b'));
  }
  expect(doc).toContain('Solo consulta un uso ya persistido');
  expect(doc).toContain('FEATURE_DISABLED');
  expect(doc).toContain('CRM_ANALYTICS_CRON_ENABLED');
  expect(doc).toContain('operaciones.clientes.gestionar');
  expect(doc).not.toContain('testWebhookAction');
});
