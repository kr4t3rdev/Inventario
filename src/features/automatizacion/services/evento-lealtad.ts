import { createHash } from 'node:crypto';

export const EVENTO_VERSION = 1;

export const EVENTOS_LEALTAD = {
  COMPRA_COMPLETADA: 'COMPRA_COMPLETADA',
  PUNTOS_ACUMULADOS: 'puntos_acumulados',
  PUNTOS_REVERTIDOS: 'puntos_revertidos',
  CUPON_REDIMIDO: 'cupon_redimido',
} as const;

type DatosEvento =
  | { tipo: 'COMPRA_COMPLETADA'; datos: { totalCentavos: number } }
  | { tipo: 'puntos_acumulados'; datos: { puntos: number } }
  | { tipo: 'puntos_revertidos'; datos: { puntos: number } }
  | { tipo: 'cupon_redimido'; datos: { descuentoCentavos: number } };

export type EventoLealtadInput = DatosEvento & {
  tenantId: string;
  clienteId: string;
  referenciaId: string;
  ahora: Date;
};

export type EventoLealtad = DatosEvento & {
  id: string;
  version: typeof EVENTO_VERSION;
  tenantId: string;
  clienteId: string;
  referenciaId: string;
  ocurridoEn: string;
};


/** @description Valida identificadores internos, sin aceptar texto libre. */
function identificadorValido(valor: unknown): valor is string {
  return typeof valor === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(valor);
}

/** @description Construye el evento interno a partir de una referencia persistida.
 * Compra y puntos ganados usan ventaId; reversión usa historialId; cupón usa el uso.
 * La fecha debe provenir del cambio de negocio, no de cada intento de entrega.
 */
export function crearEventoLealtad(input: EventoLealtadInput): EventoLealtad {
  const { ahora, tenantId, clienteId, referenciaId, tipo, datos } = input;
  const campos = ['ahora', 'tenantId', 'clienteId', 'referenciaId', 'tipo', 'datos'];
  if (Object.keys(input).some((campo) => !campos.includes(campo))
      || ![tenantId, clienteId, referenciaId].every(identificadorValido)
      || !(ahora instanceof Date) || !Number.isFinite(ahora.getTime())) {
    throw new Error('Identidad o fecha del evento de lealtad inválida');
  }

  const campo = tipo === EVENTOS_LEALTAD.COMPRA_COMPLETADA ? 'totalCentavos'
    : tipo === EVENTOS_LEALTAD.PUNTOS_ACUMULADOS || tipo === EVENTOS_LEALTAD.PUNTOS_REVERTIDOS ? 'puntos'
    : tipo === EVENTOS_LEALTAD.CUPON_REDIMIDO ? 'descuentoCentavos' : null;
  const valor = campo && datos && (datos as Record<string, unknown>)[campo];
  if (!campo || !datos || Array.isArray(datos)
      || Object.keys(datos).length !== 1 || !Object.hasOwn(datos, campo)
      || typeof valor !== 'number' || !Number.isSafeInteger(valor)
      || (tipo === EVENTOS_LEALTAD.PUNTOS_REVERTIDOS ? valor >= 0
        : valor < (tipo === EVENTOS_LEALTAD.COMPRA_COMPLETADA ? 0 : 1))) {
    throw new Error('Datos del evento de lealtad inválidos');
  }

  const identidad = JSON.stringify([EVENTO_VERSION, tenantId, tipo, referenciaId]);
  const id = `crm-v1-${createHash('sha256').update(identidad).digest('hex')}`;
  return {
    ...({ tipo, datos: { ...datos } } as DatosEvento),
    id,
    version: EVENTO_VERSION,
    tenantId,
    clienteId,
    referenciaId,
    ocurridoEn: ahora.toISOString(),
  };
}
