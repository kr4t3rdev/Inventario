import { expect, it } from 'vitest';
import { crearEventoLealtad, type EventoLealtadInput } from '../services/evento-lealtad';
import { proyectarEventoExterno } from '../services/evento-externo';

const base = { tenantId: 'tenant-privado', clienteId: 'cliente-privado', referenciaId: 'venta-privada',
  ahora: new Date('2026-12-14T08:00:00Z') };
const compra = crearEventoLealtad({ ...base, tipo: 'COMPRA_COMPLETADA', datos: { totalCentavos: 500 } });
it('proyección v1 minimizada conserva identidad y fecha pero no identificadores internos', () => {
  const salida = proyectarEventoExterno(compra);
  expect(salida).toEqual({ id: compra.id, version: 1, tipo: 'COMPRA_COMPLETADA',
    ocurridoEn: '2026-12-14T08:00:00.000Z', referencia: expect.stringMatching(/^crm-ref-v1-[a-f0-9]{64}$/),
    datos: { totalCentavos: 500, moneda: 'CUP' } });
  expect(JSON.stringify(salida)).not.toMatch(/tenant-privado|cliente-privado|venta-privada/);
  expect(proyectarEventoExterno(compra)).toEqual(salida);
  expect(proyectarEventoExterno(crearEventoLealtad({ ...base, tenantId: 'otro', tipo: 'COMPRA_COMPLETADA', datos: { totalCentavos: 500 } })).referencia)
    .not.toEqual(salida.referencia);
});
it.each([
  { tipo: 'cupon_redimido', datos: { descuentoCentavos: 20 }, esperado: { descuentoCentavos: 20, moneda: 'CUP' } },
  { tipo: 'puntos_acumulados', datos: { puntos: 5 }, esperado: { puntos: 5 } },
  { tipo: 'puntos_revertidos', datos: { puntos: -5 }, esperado: { puntos: -5 } },
  { tipo: 'cashback_acumulado', datos: { puntos: 20, recompensaCentavos: 10, moneda: 'CUP' }, esperado: { puntos: 20, recompensaCentavos: 10, moneda: 'CUP' } },
  { tipo: 'cashback_revertido', datos: { puntos: -20, moneda: 'CUP' }, esperado: { puntos: -20, moneda: 'CUP' } },
])('mantiene solo datos específicos de $tipo', ({ tipo, datos, esperado }) => {
  const evento = crearEventoLealtad({ ...base, tipo, datos } as EventoLealtadInput);
  expect(proyectarEventoExterno(evento).datos).toEqual(esperado);
});
it.each([{ version: 2 }, { id: 'inventado' }, { ocurridoEn: 'fecha inválida' },
  { datos: { totalCentavos: 500, email: 'fixture@example.test' } }, { clienteId: 'x@example.test' }, { tipo: 'MANUAL' }])
('rechaza evento alterado o no autorizado %j', cambios => {
  expect(() => proyectarEventoExterno({ ...compra, ...cambios })).toThrow();
});
