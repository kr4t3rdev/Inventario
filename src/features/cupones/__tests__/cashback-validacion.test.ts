import { expect, it } from 'vitest';
import { validarCupon, type CuponInfo, type ValidacionParams } from '../services/cupon-validator';

const cupon: CuponInfo = {
  cuponId: 'c1', codigo: 'CASH', tipo: 'CASHBACK_PUNTOS', valor: 10, usoMinimo: null, usoMaximo: null,
  vecesMaximo: 2, vecesPorCliente: 1, validoDesde: new Date(0), validoHasta: null, activo: true,
  aplicableA: 'PRODUCTO', filtros: { productoIds: ['p1'] }, canalAplicacion: 'POS', segmentoTarget: null, vecesUsado: 0,
};
const programa = { activo: true, monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100 };
const cashback = { habilitado: true, descuentoVenta: 100, monedaVenta: 'CUP', programa };
const input = {
  cupon, totalCompra: 2100, canal: 'POS', clienteId: 'cliente1',
  contexto: { lineas: [{ productoId: 'p1', cantidad: 1, precioUnitario: 1000 },
    { productoId: 'p2', cantidad: 1, precioUnitario: 1000 }], costoEnvio: 100 },
  cashback,
};
const validar = (cambios: Partial<typeof input> = {}) => validarCupon({ ...input, ...cambios } as ValidacionParams);

it('valida beneficio tipado exclusivamente en puntos sobre productos elegibles netos', () => {
  expect(validar()).toMatchObject({ valido: true, descuento: 0, cashback: {
    baseElegibleCentavos: 950, recompensaCentavos: 95, puntos: 95, moneda: 'CUP',
    lineas: [{ indice: 0, cantidad: 1, baseElegibleCentavos: 950 }],
  } });
});
it.each([
  { cashback: { ...cashback, habilitado: false } },
  { cashback: { ...cashback, programa: { ...programa, activo: false } } },
  { cashback: { ...cashback, programa: { ...programa, monedaCanje: 'USD' } } },
  { cashback: { ...cashback, programa: { ...programa, monedaCanje: null } } },
  { cashback: { ...cashback, descuentoVenta: 2000 } },
  { clienteId: null },
  { cupon: { ...cupon, vecesUsado: 2 } },
  { cupon: { ...cupon, usoMinimo: 2000 } },
  { cupon: { ...cupon, segmentoTarget: 'VIP' } },
  { cupon: { ...cupon, valor: 0.01 } },
  { contexto: { lineas: [], costoEnvio: 100 } },
])('rechaza cashback no habilitado o sin evidencia: %j', cambio => {
  expect(validar(cambio as Partial<typeof input>)).toMatchObject({ valido: false });
});
