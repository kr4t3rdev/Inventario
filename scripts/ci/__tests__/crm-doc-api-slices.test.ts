import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('referencia de CRM, lealtad y cupones usa acciones auditadas y gates exactos', () => {
  const doc = readFileSync('docs/modules/crm-fidelizacion/api-reference.md', 'utf8').split('## Módulo Analytics')[0];
  for (const name of ['getSegmentosDeClienteAction', 'buscarDuplicadosAction', 'actualizarPerfilCdpAction',
    'getProgramaLealtadAction', 'getHistorialPuntosAction', 'cotizarCuponPosAction']) expect(doc).toContain(name);
  expect(doc).toContain('operaciones.clientes.gestionar');
  expect(doc).toContain('ventas.venta.registrar');
  expect(doc).toContain('Solo consulta un uso ya persistido');
  expect(doc).not.toContain('getProgramaAction');
  expect(doc).not.toContain('deleteCuponAction');
});


it('referencia de analytics y automatización distingue consulta y bloqueos', () => {
  const doc = readFileSync('docs/modules/crm-fidelizacion/api-reference.md', 'utf8').split('## Módulo Analytics')[1];
  for (const name of ['getSegmentoDistribucionAction', 'getTopClientesCLVAction', 'getClientesChurnRiskAction',
    'getEstadoAutomatizacionAction', 'getEjecucionesTriggerAction', 'getChurnTrendAction']) expect(doc).toContain(name);
  expect(doc).toContain('FEATURE_DISABLED');
  expect(doc).toContain('entregaHabilitada: false');
  expect(doc).not.toContain('testWebhookAction');
  expect(doc).not.toContain('getRFMDistributionAction');
});
