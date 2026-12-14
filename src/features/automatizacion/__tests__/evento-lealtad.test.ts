import { describe, expect, it } from 'vitest';
import {
  crearEventoLealtad,
  EVENTO_VERSION,
  type EventoLealtadInput,
} from '../services/evento-lealtad';

const compra = {
  tipo: 'COMPRA_COMPLETADA',
  tenantId: 'tenant-1',
  clienteId: 'cliente-1',
  referenciaId: 'venta-1',
  datos: { totalCentavos: 45000 },
  ahora: new Date('2026-12-10T00:00:00.000Z'),
} as const;

describe('contrato interno de eventos de lealtad', () => {
  it('mantiene la identidad por tenant, tipo y referencia, no por fecha ni importe', () => {
    const primero = crearEventoLealtad(compra);
    expect(primero).toMatchObject({
      version: EVENTO_VERSION, tenantId: 'tenant-1', clienteId: 'cliente-1',
      referenciaId: 'venta-1', ocurridoEn: '2026-12-10T00:00:00.000Z',
    });
    expect(primero.id).toMatch(/^crm-v1-[a-f0-9]{64}$/);
    expect(crearEventoLealtad({
      ...compra, datos: { totalCentavos: 1 }, ahora: new Date(0),
    }).id).toBe(primero.id);
    expect(crearEventoLealtad({ ...compra, tenantId: 'tenant-2' }).id).not.toBe(primero.id);
    expect(crearEventoLealtad({ ...compra, referenciaId: 'venta-2' }).id).not.toBe(primero.id);
    expect(crearEventoLealtad({
      ...compra, tipo: 'puntos_acumulados', datos: { puntos: 5 },
    }).id).not.toBe(primero.id);
  });

  it('admite solo datos numéricos mínimos por evento y copia el payload', () => {
    const datos = { descuentoCentavos: 500 };
    const evento = crearEventoLealtad({ ...compra, tipo: 'cupon_redimido', datos });
    datos.descuentoCentavos = 0;
    expect(evento.datos).toEqual({ descuentoCentavos: 500 });
    expect(Object.keys(evento).sort()).toEqual([
      'clienteId', 'datos', 'id', 'ocurridoEn', 'referenciaId', 'tenantId', 'tipo', 'version',
    ]);
  });

  it('contrato de reversión usa movimiento persistido y puntos negativos sin datos adicionales', () => {
    const input: EventoLealtadInput = { ...compra, tipo: 'puntos_revertidos', referenciaId: 'mov-1', datos: { puntos: -3 } };
    const evento = crearEventoLealtad(input);
    expect(evento).toMatchObject({ tipo: 'puntos_revertidos', referenciaId: 'mov-1', datos: { puntos: -3 } });
    expect(crearEventoLealtad({ ...input, referenciaId: 'mov-2' }).id).not.toBe(evento.id);
    for (const datos of [{ puntos: 0 }, { puntos: 3 }, { puntos: -1.5 }, { puntos: -3, email: 'fixture@example.test' }]) {
      expect(() => crearEventoLealtad({ ...input, datos } as EventoLealtadInput)).toThrow();
    }
  });

  it('separa recompensa cashback de descuentos y de reversiones ordinarias', () => {
    const ganado = { ...compra, tipo: 'cashback_acumulado', referenciaId: 'mov-cash',
      datos: { puntos: 100, recompensaCentavos: 50, moneda: 'CUP' } } as unknown as EventoLealtadInput;
    const reverso = { ...compra, tipo: 'cashback_revertido', referenciaId: 'mov-cash',
      datos: { puntos: -33, moneda: 'CUP' } } as unknown as EventoLealtadInput;
    expect(crearEventoLealtad(ganado)).toMatchObject({ tipo: 'cashback_acumulado', datos: ganado.datos });
    expect(crearEventoLealtad(reverso)).toMatchObject({ tipo: 'cashback_revertido', datos: reverso.datos });
    expect(crearEventoLealtad(ganado).id).not.toBe(crearEventoLealtad(reverso).id);
    for (const datos of [{ puntos: 0, recompensaCentavos: 50, moneda: 'CUP' },
      { puntos: 100, recompensaCentavos: 0, moneda: 'CUP' }, { puntos: 100, recompensaCentavos: 50, moneda: 'cup' },
      { puntos: 100, recompensaCentavos: 50, moneda: 'CUP', email: 'fixture@example.test' }]) {
      expect(() => crearEventoLealtad({ ...ganado, datos } as EventoLealtadInput)).toThrow();
    }
    for (const datos of [{ puntos: 33, moneda: 'CUP' }, { puntos: -33, moneda: 'CUP', recompensaCentavos: 10 }]) {
      expect(() => crearEventoLealtad({ ...reverso, datos } as EventoLealtadInput)).toThrow();
    }
  });

  it.each([
    { tenantId: '' }, { clienteId: ' ' }, { referenciaId: 'a:b' },
    { tenantId: 'a'.repeat(129) }, { clienteId: 'persona@example.test' },
    { tipo: 'puntos_revertidos' }, { tipo: 'tier_cambiado' },
    { datos: { totalCentavos: -1 } }, { datos: { totalCentavos: 1.5 } },
    { datos: { totalCentavos: Infinity } }, { datos: { totalCentavos: '1' } },
    { datos: { totalCentavos: 1, email: 'persona@example.test' } },
    { datos: { puntos: 1 } }, { datos: null }, { datos: [] },
    { tipo: 'puntos_acumulados', datos: { puntos: 0 } },
    { tipo: 'cupon_redimido', datos: { descuentoCentavos: 0 } },
    { secreto: 'fixture' }, { ahora: new Date(NaN) }, { ahora: '2026-12-10' },
  ])('rechaza un evento fuera del contrato: %j', (cambio) => {
    expect(() => crearEventoLealtad({ ...compra, ...cambio } as EventoLealtadInput)).toThrow();
  });
});
