/**
 * @description Validación y aplicación de cupones de descuento.
 *
 * Verifica fechas, límites de uso, monto mínimo, canal aplicable
 * y segmento del cliente. Calcula el descuento según el tipo de cupón.
 *
 * @module features/cupones/services/cupon-validator
 */

import { calcularCashback, type BeneficioCashback } from './cashback-calculo';

export interface CuponInfo {
  cuponId: string;
  codigo: string;
  tipo: 'PORCENTAJE' | 'FIJO' | '2X1' | 'ENVIO_GRATIS' | 'PRODUCTO_GRATIS' | 'CASHBACK_PUNTOS';
  valor: number;
  usoMinimo: number | null;
  usoMaximo: number | null;
  vecesMaximo: number | null;
  vecesPorCliente: number | null;
  validoDesde: Date;
  validoHasta: Date | null;
  activo: boolean;
  aplicableA: string | null;
  filtros: Record<string, unknown> | null;
  canalAplicacion: string | null;
  segmentoTarget: string | null;
  vecesUsado: number;
}

export interface LineaCarrito {
  productoId: string;
  categoriaId?: string | null;
  precioUnitario: number;
  cantidad: number;
}

export interface ContextoCupon {
  lineas: LineaCarrito[];
  costoEnvio?: number;
  aplicableA?: string | null;
  filtros?: Record<string, unknown> | null;
}

function lineasElegibles(contexto: ContextoCupon, totalCompra: number): LineaCarrito[] {
  const { lineas, aplicableA, filtros } = contexto;
  if (lineas.some(({ precioUnitario, cantidad }) =>
    !Number.isSafeInteger(precioUnitario) || precioUnitario < 0
    || !Number.isSafeInteger(cantidad) || cantidad <= 0)) return [];
  const costoEnvio = contexto.costoEnvio ?? 0;
  if (!Number.isSafeInteger(costoEnvio) || costoEnvio < 0) return [];
  const total = subtotal(lineas) + costoEnvio;
  if (!Number.isSafeInteger(total) || total !== totalCompra) return [];
  if (aplicableA == null || aplicableA === 'TODOS') return lineas;
  if (aplicableA !== 'PRODUCTO' && aplicableA !== 'CATEGORIA') return [];
  const ids = filtros?.[aplicableA === 'PRODUCTO' ? 'productoIds' : 'categoriaIds'];
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return [];
  return lineas.filter((linea) => {
    const id = aplicableA === 'PRODUCTO' ? linea.productoId : linea.categoriaId;
    return typeof id === 'string' && ids.includes(id);
  });
}

function subtotal(lineas: LineaCarrito[]): number {
  return lineas.reduce((total, linea) => total + linea.precioUnitario * linea.cantidad, 0);
}

/** Suma las unidades menos costosas sin crear una entrada por unidad. */
function subtotalUnidadesBaratas(lineas: LineaCarrito[], cantidad: number): number {
  let resultado = 0;
  for (const linea of [...lineas].sort((a, b) => a.precioUnitario - b.precioUnitario)) {
    const unidades = Math.min(cantidad, linea.cantidad);
    resultado += unidades * linea.precioUnitario;
    cantidad -= unidades;
    if (cantidad === 0) break;
  }
  return resultado;
}

function descuento2x1(lineas: LineaCarrito[], valor: number, filtros?: Record<string, unknown> | null): number {
  const grupo = filtros?.unidadesElegibles ?? 2;
  const porcentaje = filtros?.porcentajeDescuento ?? (valor > 0 ? valor : 100);
  if (typeof grupo !== 'number' || !Number.isSafeInteger(grupo) || grupo < 2
    || typeof porcentaje !== 'number' || !Number.isFinite(porcentaje)
    || porcentaje < 0 || porcentaje > 100) return 0;
  const cantidad = lineas.reduce((total, linea) => total + linea.cantidad, 0);
  if (!Number.isSafeInteger(cantidad)) return 0;
  const gratis = Math.floor(cantidad / grupo);
  return Math.floor(subtotalUnidadesBaratas(lineas, gratis) * porcentaje / 100);
}

function descuentoProductoGratis(lineas: LineaCarrito[], filtros?: Record<string, unknown> | null): number {
  const cantidad = filtros?.unidadesGratis ?? 1;
  if (typeof cantidad !== 'number' || !Number.isSafeInteger(cantidad) || cantidad <= 0) return 0;
  const ids = filtros?.productoIds;
  if (ids === undefined) return subtotalUnidadesBaratas(lineas, cantidad);
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return 0;
  return subtotalUnidadesBaratas(lineas.filter((linea) => ids.includes(linea.productoId)), cantidad);
}

export interface ValidacionParams {
  cupon: CuponInfo;
  totalCompra: number;
  canal: string;
  clienteId?: string | null;
  segmentoCliente?: string | null;
  productoIds?: string[]; // compatibilidad del contrato; no acredita elegibilidad
  contexto?: Pick<ContextoCupon, 'lineas' | 'costoEnvio'>;
  /** Contexto exclusivamente construido en servidor; sin él el cashback permanece deshabilitado. */
  cashback?: {
    habilitado: boolean;
    descuentoVenta: number;
    monedaVenta: string;
    programa: { activo: boolean; monedaCanje: string | null; puntosMinimos: number; valorCanje: number } | null;
  };
  usosPorCliente?: number;
  ahora?: Date;
}

export interface ValidacionResultado {
  valido: boolean;
  motivoRechazo?: string;
  descuento?: number;
  cashback?: BeneficioCashback;
}

/**
 * @description Valida un cupón contra todas las reglas de negocio.
 * @param {ValidacionParams} params - Datos del cupón y contexto de uso.
 * @returns {ValidacionResultado} Si es válido y el descuento calculado.
 */
export function validarCupon(params: ValidacionParams): ValidacionResultado {
  const { cupon, totalCompra, canal, segmentoCliente, contexto, usosPorCliente = 0, ahora = new Date() } = params;

  // 1. ¿Está activo?
  if (!cupon.activo) {
    return { valido: false, motivoRechazo: 'El cupón no está activo' };
  }

  // 2. ¿Está en rango de fechas?
  if (ahora < cupon.validoDesde) {
    return { valido: false, motivoRechazo: 'El cupón aún no está disponible' };
  }
  if (cupon.validoHasta && ahora > cupon.validoHasta) {
    return { valido: false, motivoRechazo: 'El cupón expiró' };
  }

  // 3. ¿Se excedió el límite total de usos?
  if (cupon.vecesMaximo != null && cupon.vecesUsado >= cupon.vecesMaximo) {
    return { valido: false, motivoRechazo: 'El cupón alcanzó su límite de usos' };
  }

  // 4. ¿Se excedió el límite por cliente?
  if (cupon.vecesPorCliente != null && (!params.clienteId || usosPorCliente >= cupon.vecesPorCliente)) {
    return { valido: false, motivoRechazo: 'Ya usaste este cupón el máximo de veces permitido' };
  }

  // 5. ¿Cumple el monto mínimo de compra?
  if (cupon.usoMinimo != null && totalCompra < cupon.usoMinimo) {
    return { valido: false, motivoRechazo: `Se requiere una compra mínima de ${formatMonto(cupon.usoMinimo)}` };
  }

  // 6. ¿Es aplicable al canal?
  if (cupon.canalAplicacion && cupon.canalAplicacion !== 'TODOS' && cupon.canalAplicacion !== canal) {
    return { valido: false, motivoRechazo: 'Este cupón no es válido para este canal' };
  }

  // 7. El segmento requiere identidad y coincidencia confirmadas.
  if ((cupon.segmentoTarget || cupon.aplicableA === 'SEGMENTO')
    && (!params.clienteId || !cupon.segmentoTarget || cupon.segmentoTarget !== segmentoCliente)) {
    return { valido: false, motivoRechazo: 'Este cupón no es válido para tu segmento' };
  }

  // 8. Solo el contexto verificado acredita productos, categorías e importes.
  const aplicableA = cupon.aplicableA === 'SEGMENTO' ? 'TODOS' : cupon.aplicableA;
  if (!contexto && aplicableA != null && aplicableA !== 'TODOS') {
    return { valido: false, motivoRechazo: 'No se pudo verificar el carrito del cupón' };
  }

  if (cupon.tipo === 'CASHBACK_PUNTOS') {
    const cashback = params.cashback;
    if (!cashback?.habilitado || !cashback.programa?.activo || !params.clienteId || !contexto) {
      return { valido: false, motivoRechazo: 'Cashback no disponible' };
    }
    const elegibles = new Set(lineasElegibles({ ...contexto, aplicableA, filtros: cupon.filtros }, totalCompra));
    if (cupon.usoMinimo != null && subtotal(contexto.lineas) - cashback.descuentoVenta < cupon.usoMinimo) {
      return { valido: false, motivoRechazo: 'El neto no cumple el mínimo del cupón' };
    }
    const beneficio = calcularCashback({
      lineas: contexto.lineas.map(l => ({ ...l, elegible: elegibles.has(l) })),
      descuentoVenta: cashback.descuentoVenta, porcentaje: cupon.valor, usoMaximo: cupon.usoMaximo,
      monedaVenta: cashback.monedaVenta, monedaCanje: cashback.programa.monedaCanje,
      puntosMinimos: cashback.programa.puntosMinimos, valorCanjeCentavos: cashback.programa.valorCanje,
    });
    return beneficio ? { valido: true, descuento: 0, cashback: beneficio }
      : { valido: false, motivoRechazo: 'El cupón no genera un beneficio aplicable' };
  }

  const descuento = calcularDescuento({
    tipo: cupon.tipo,
    valor: cupon.valor,
    totalCompra,
    usoMaximo: cupon.usoMaximo,
    contexto: contexto ? { ...contexto, aplicableA, filtros: cupon.filtros } : undefined,
  });

  if (descuento <= 0) {
    return { valido: false, motivoRechazo: 'El cupón no genera un beneficio aplicable' };
  }
  return { valido: true, descuento };
}

/**
 * @description Calcula el descuento monetario según el tipo de cupón.
 * Todos los montos operan en centavos para consistencia con el resto del sistema.
 * @param {object} params - Parámetros de cálculo.
 * @param {string} params.tipo - Tipo de cupón.
 * @param {number} params.valor - Valor del cupón (en centavos para FIJO/ENVIO_GRATIS; en porcentaje para PORCENTAJE).
 * @param {number} params.totalCompra - Total de la compra en centavos (incluye envío cuando hay contexto).
 * @param {number | null} params.usoMaximo - Descuento máximo (centavos).
 * @returns {number} Descuento en centavos.
 */
export function calcularDescuento(params: {
  tipo: string;
  valor: number;
  totalCompra: number;
  usoMaximo: number | null;
  contexto?: ContextoCupon;
}): number {
  const { valor, totalCompra, usoMaximo } = params;
  const importes = usoMaximo == null ? [valor, totalCompra] : [valor, totalCompra, usoMaximo];
  if (importes.some((importe) => !Number.isFinite(importe) || importe < 0)) {
    return 0;
  }
  const elegibles = params.contexto ? lineasElegibles(params.contexto, totalCompra) : [];
  const base = params.contexto && ['PORCENTAJE', 'FIJO', '2X1', 'PRODUCTO_GRATIS'].includes(params.tipo)
    ? subtotal(elegibles)
    : totalCompra;
  let descuento = 0;

  switch (params.tipo) {
    case 'PORCENTAJE':
      descuento = Math.floor((base * Math.min(valor, 100)) / 100);
      break;
    case 'FIJO':
      // `valor` ya está en centavos (consistente con el resto del sistema)
      descuento = Math.floor(params.valor);
      break;
    case 'ENVIO_GRATIS':
      // Nunca descontar envío sin un costo real y un carrito elegible.
      descuento = elegibles.length > 0 ? Math.min(valor, params.contexto?.costoEnvio ?? 0) : 0;
      break;
    case 'CASHBACK_PUNTOS':
      // Cashback en puntos no genera descuento directo
      descuento = 0;
      break;
    case '2X1':
      descuento = descuento2x1(elegibles, valor, params.contexto?.filtros);
      break;
    case 'PRODUCTO_GRATIS':
      descuento = descuentoProductoGratis(elegibles, params.contexto?.filtros);
      break;
    default:
      descuento = 0;
  }

  // Aplicar límite máximo si existe
  if (params.usoMaximo != null && descuento > params.usoMaximo) {
    descuento = params.usoMaximo;
  }

  // El descuento no puede exceder el total
  if (descuento > base) {
    descuento = base;
  }

  return Math.max(0, Math.floor(descuento));
}

/**
 * @description Formatea un monto en centavos a string legible.
 * @param {number} centavos - Monto en centavos.
 * @returns {string} Monto formateado.
 */
function formatMonto(centavos: number): string {
  return `$${(centavos / 100).toFixed(2)}`;
}
