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
