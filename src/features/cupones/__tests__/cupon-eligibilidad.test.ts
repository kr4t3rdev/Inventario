import { describe, expect, it } from 'vitest';
import { validarCupon, type CuponInfo } from '../services/cupon-validator';

const cupon: CuponInfo = {
  cuponId: 'cupon-1', codigo: 'CRM', tipo: 'PORCENTAJE', valor: 10,
  usoMinimo: null, usoMaximo: null, vecesMaximo: null, vecesPorCliente: null,
  validoDesde: new Date('2025-01-01'), validoHasta: null, activo: true,
  aplicableA: null, filtros: null, canalAplicacion: 'POS', segmentoTarget: null, vecesUsado: 0,
};
const contexto = { lineas: [
  { productoId: 'p1', categoriaId: 'c1', precioUnitario: 200, cantidad: 2 },
  { productoId: 'p2', categoriaId: 'c2', precioUnitario: 600, cantidad: 1 },
] };
const base = { cupon, contexto, totalCompra: 1000, canal: 'POS', ahora: new Date('2026-06-01') };

describe('validación de elegibilidad del cupón', () => {
  it('requiere cliente y segmento confirmado, y canal aplicable', () => {
    const segmentado = { ...cupon, aplicableA: 'SEGMENTO', segmentoTarget: 'VIP' };
    expect(validarCupon({ ...base, cupon: segmentado }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: segmentado, clienteId: 'cliente', segmentoCliente: null }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: segmentado, clienteId: 'cliente', segmentoCliente: 'NUEVO' }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: segmentado, clienteId: 'cliente', segmentoCliente: 'VIP' }))
      .toEqual({ valido: true, descuento: 100 });
    expect(validarCupon({ ...base, cupon: segmentado, clienteId: 'cliente', segmentoCliente: 'VIP', canal: 'WEB' }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: { ...cupon, aplicableA: 'SEGMENTO' } }).valido).toBe(false);
  });

  it('no canjea sin cliente cuando existe límite por cliente', () => {
    expect(validarCupon({ ...base, cupon: { ...cupon, vecesPorCliente: 1 } }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: { ...cupon, vecesPorCliente: 1 }, clienteId: 'cliente', usosPorCliente: 1 }).valido).toBe(false);
  });

  it('ignora los identificadores suministrados por el cliente y acota al subtotal elegible', () => {
    const filtrado = { ...cupon, aplicableA: 'CATEGORIA', filtros: { categoriaIds: ['c1'] } };
    expect(validarCupon({ ...base, cupon: filtrado, productoIds: ['otro'] }))
      .toEqual({ valido: true, descuento: 40 });
    expect(validarCupon({ ...base, cupon: { ...filtrado, filtros: { categoriaIds: ['otro'] } }, productoIds: ['otro'] }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: filtrado, contexto: undefined, productoIds: ['p1'] }).valido).toBe(false);
  });

  it('rechaza reglas desactivadas, beneficio cero y mínimos no alcanzados', () => {
    expect(validarCupon({ ...base, cupon: { ...cupon, tipo: 'CASHBACK_PUNTOS' } }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: { ...cupon, tipo: 'ENVIO_GRATIS' } }).valido).toBe(false);
    expect(validarCupon({ ...base, cupon: { ...cupon, usoMinimo: 1001 } }).valido).toBe(false);
    expect(validarCupon({ ...base, totalCompra: 1200 }).valido).toBe(false);
  });
});
