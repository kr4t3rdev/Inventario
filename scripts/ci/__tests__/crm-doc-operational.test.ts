import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = (path: string) => readFileSync(path, 'utf8');
const read = (page: string) => source('docs/modules/crm-fidelizacion/' + page + '.md');


it('CDP expone solo datos de contacto explícitos y consultas acotadas', () => {
  const doc = read('cdp');
  const ui = source('src/features/crm/components/editar-perfil-cdp.tsx');
  const actions = source('src/features/crm/actions.ts');
  for (const name of ['getSegmentosDeClienteAction', 'buscarDuplicadosAction', 'actualizarPerfilCdpAction']) {
    expect(doc).toContain(name);
    expect(actions).toContain('export const ' + name);
  }
  for (const field of ['email', 'telefonoSecondary', 'fechaNacimiento']) {
    expect(ui).toContain('value="' + field + '"');
    expect(doc).toContain('\x60' + field + '\x60');
  }
  expect(doc).toContain('Solo consulta');
  expect(doc).toContain('operaciones.clientes.gestionar');
  expect(doc).not.toContain('updateSegmentoAction');
});

it('CDP actualiza neto confirmado una vez y no habilita fusión', () => {
  const doc = read('cdp');
  const service = source('src/features/crm/services/cdp-perfil-service.ts');
  expect(service).toContain('cdpCompraProcesada: false');
  expect(service).toContain("['ENTREGADA', 'FACTURADA']");
  expect(doc).toContain('cdpCompraProcesada');
  expect(doc).toContain('D2');
  expect(doc).toContain('no se promete corrección automática');
  expect(doc).not.toContain('encontrarDuplicadosAction');
  expect(doc).not.toContain('canalPreferido: venta.canal');
});
