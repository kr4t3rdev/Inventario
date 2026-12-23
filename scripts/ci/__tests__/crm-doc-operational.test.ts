import { existsSync, readFileSync } from 'node:fs';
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
  expect(doc).toContain('No se deduce agregado de ventas legacy null');
  expect(doc).not.toContain('encontrarDuplicadosAction');
  expect(doc).not.toContain('canalPreferido: venta.canal');
});

it('cupones distinguen centavos, contexto de carrito y cashback gateado', () => {
  const doc = read('cupones');
  const validator = source('src/features/cupones/services/cupon-validator.ts');
  expect(validator).toContain('descuento = Math.floor(params.valor)');
  expect(doc).toContain('valor en centavos, sin multiplicarlo por 100');
  expect(doc).toContain('POS actual no suministra costoEnvio');
  expect(doc).toContain('unidadesElegibles');
  for (const term of ['CRM_CASHBACK_PUNTOS_ENABLED', 'cashbackPuntosEsperados', 'CuponCashbackLinea', 'descuentoAplicado=0']) expect(doc).toContain(term);
  expect(doc).not.toContain('D3 pendiente');
  expect(read('lealtad')).toContain('REVERSO_CASHBACK');
  expect(read('automatizacion')).toContain('cashback_revertido');
  expect(read('api-reference')).toContain('cashbackPuntosEsperados');
  expect(doc).not.toContain('floor(valor * 100)');
});

it('checkout confirma reserva atómica, no una aplicación legacy independiente', () => {
  const doc = read('cupones');
  const reservation = source('src/features/cupones/services/cupon-reserva.ts');
  expect(reservation).toContain('FOR UPDATE');
  expect(reservation).toContain('CUPON_CONFLICTO');
  expect(doc).toContain('registrarUsoCupon');
  expect(doc).toContain('CUPON_CONFLICTO');
  expect(doc).toContain('no reserva');
  expect(doc).toContain('cotizarCuponPosAction');
  expect(doc).not.toContain('createABTestAction');
  expect(doc).not.toContain('getCuponAction');
});

it('integración POS documenta revalidación y dos políticas de caja', () => {
  const doc = read('integracion-ventas');
  expect(doc).toContain('cotizarCuponPosAction');
  expect(doc).toContain('registrarUsoCupon');
  expect(doc).toContain('TOLERANTE');
  expect(doc).toContain('ESTRICTA');
  expect(doc).toContain('no alterar silenciosamente el total');
  expect(doc).not.toContain('await tx.cuponUso.create');
});

it('integración documenta misma transacción y E2E solo desechable', () => {
  const doc = read('integracion-ventas');
  const wrapper = source('src/features/ventas/services/lealtad-integration.ts');
  expect(wrapper).toContain('acumularPuntosPorCompraTx(tx');
  expect(doc).toContain('dentro de la transacción');
  expect(doc).toContain('cdpCompraProcesada=false');
  expect(doc).toContain('playwright.crm.config.ts');
  expect(doc).toContain('el esquema desechable completo');
  expect(doc).not.toContain('fuera de la transacción');
  expect(doc).not.toContain('no debe fallar la venta');
});

it('lealtad usa neto en centavos, ratio y compra confirmada', () => {
  const doc = read('lealtad');
  const ledger = source('src/features/lealtad/services/lealtad-ledger-service.ts');
  expect(ledger).toContain('.div(100)');
  expect(ledger).toContain("'COMPRA', ventaId");
  expect(doc).toContain('floor(totalNetoCentavos × puntosPorPeso / 100)');
  expect(doc).toContain('solo consulta');
  expect(doc).toContain('No recalcula');
  expect(doc).not.toContain('Resultado: 50000 puntos');
});

it('lealtad documenta reversión transaccional sin habilitar canje', () => {
  const doc = read('lealtad');
  const ui = source('src/features/lealtad/components/lealtad-fidelizacion.tsx');
  for (const action of ['getProgramaLealtadAction', 'getClienteLealtadAction', 'getHistorialPuntosAction']) {
    expect(ui).toContain(action);
    expect(doc).toContain(action);
  }
  expect(doc).toContain('COMPRA-{ventaId}');
  expect(doc).toContain('D2');
  expect(doc).toContain('REVERSO_COMPRA');
  expect(doc).toContain('Puntos pendientes de compensar');
  expect(doc).not.toContain('reversión de puntos y CDP en devolución/anulación está pendiente');
  expect(read('cdp')).toContain('cdpImporteRevertido');
  expect(read('cdp')).toContain('cdpFrecuenciaRevertida');
  expect(doc).not.toContain('getProgramaAction');
  expect(doc).not.toContain('fuera de la transacción');
});

it('analytics distingue CLV mayor, compras netas y basket por snapshot', () => {
  const doc = read('analytics');
  const history = source('src/features/cliente-analytics/services/historial-compras.ts');
  const job = source('src/features/cliente-analytics/jobs/analytics-nightly-job.ts');
  expect(history).toContain('REGISTRADA');
  expect(job).toContain('clvResult.clvHistorico / 100');
  expect(doc).toContain('unidades monetarias');
  expect(doc).toContain('margen fijo del 25%');
  expect(doc).toContain('reemplaza foto completa');
  expect(doc).not.toContain('vidaPromedioAnios');
});

it('analytics no confunde riesgo histórico, cohortes ni programación real', () => {
  const doc = read('analytics');
  const cohort = source('src/features/cliente-analytics/services/coorte-analyzer.ts');
  const cron = source('src/app/api/cron/fidelizacion-analytics/route.ts');
  expect(cohort).toContain('observables === 0 ? null');
  expect(cron).toContain('CRON_DESACTIVADO');
  expect(doc).toContain('null si ningún miembro es observable');
  expect(doc).toContain('FEATURE_DISABLED');
  expect(doc).toContain('Scheduling D4 no habilitado');
  for (const term of ['08:00–10:00 UTC', 'AnalyticsCronCursor', 'AnalyticsCronEjecucion', 'alertaPendiente']) expect(doc).toContain(term);
  expect(cron).toContain('FUERA_VENTANA');
  expect(doc).not.toContain('0 2 * * *');
  expect(doc).not.toContain('getRFMDistributionAction');
});

it('eventos de automatización son internos y se basan en referencias reales', () => {
  const doc = read('automatizacion');
  const event = source('src/features/automatizacion/services/evento-lealtad.ts');
  for (const type of ['COMPRA_COMPLETADA', 'puntos_acumulados', 'cupon_redimido', 'puntos_revertidos']) {
    expect(event).toContain(type);
    expect(doc).toContain(type);
  }
  expect(doc).toContain('CRM_LOYALTY_OUTBOX_ENABLED');
  expect(doc).toContain('No es payload externo aprobado');
  for (const term of ['proyectarEventoExterno', 'CRM_LOYALTY_DELIVERY_ENABLED', 'DestinoWebhookCrm', 'EntregaWebhookCrm', 'procesarEntregaCrm', '30 días', '90 días']) expect(doc).toContain(term);
  expect(doc).not.toContain('delayMinutos: 30');
});

it('simulación local no equivale a envío, retry ni autorización', () => {
  const doc = read('automatizacion');
  const dispatch = source('src/features/automatizacion/services/webhook-dispatcher.ts');
  expect(dispatch).toContain('intentos: 0');
  expect(doc).toContain('intentos=0');
  expect(doc).toContain('SIMULADOR_LOCAL');
  expect(doc).toContain('CRM_LOYALTY_SIMULATION_ENABLED');
  expect(doc).toContain('D4');
  expect(doc).not.toContain('testWebhookAction');
  expect(doc).not.toContain('whk_secret_abc123');
});

it('todas las menciones de acciones en las guías finales corresponden a exports existentes', () => {
  const folders = ['crm', 'lealtad', 'cupones', 'cliente-analytics', 'automatizacion', 'fidelizacion-dashboard', 'ventas'];
  const exports = new Set<string>();
  for (const folder of folders) {
    for (const filename of ['actions.ts', 'actions-admin.ts', 'actions-observabilidad.ts']) {
      const file = 'src/features/' + folder + '/' + filename;
      if (!existsSync(file)) continue;
      for (const match of source(file).matchAll(/export const (\w+Action)\b/g)) exports.add(match[1]);
    }
  }
  const missing: string[] = [];
  for (const page of ['README', 'dashboard-kpis', 'api-reference', 'cdp', 'cupones', 'integracion-ventas', 'lealtad', 'analytics', 'automatizacion']) {
    for (const match of read(page).matchAll(/\b([a-zA-Z]\w*Action)\b/g)) {
      if (match[1] !== 'withAction' && !exports.has(match[1])) missing.push(page + ': ' + match[1]);
    }
  }
  expect(missing).toEqual([]);
});

it('D1 documenta el copy implementado, no una decisión pendiente', () => {
  const ui = source('src/features/ventas/components/pos-cobro-dialog.tsx');
  for (const message of ['Selecciona un cliente para aplicar el cupón', 'No se pudo aplicar el cupón. Revisa el código o retíralo para continuar', 'El cupón no se aplicó. El total se mantiene sin descuento', 'Retirar cupón']) {
    expect(ui).toContain(message);
    expect(read('cupones')).toContain(message);
  }
  expect(read('README')).toContain('D1 implementado');
});
