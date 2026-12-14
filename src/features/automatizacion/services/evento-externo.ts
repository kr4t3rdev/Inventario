import { createHash } from 'node:crypto';
import { crearEventoLealtad, EVENTO_VERSION, type EventoLealtadInput } from './evento-lealtad';

export type EventoRetenido = {
  id: string; version: number; tipo: string; tenantId: string; clienteId: string;
  referenciaId: string; ocurridoEn: string | Date; datos: unknown;
};

/** D4: contrato externo v1 separado del envelope interno. Nunca transmite IDs internos o payload libre. */
export function proyectarEventoExterno(fila: EventoRetenido) {
  const ahora = fila.ocurridoEn instanceof Date ? fila.ocurridoEn : new Date(fila.ocurridoEn);
  const evento = crearEventoLealtad({
    tenantId: fila.tenantId, clienteId: fila.clienteId, referenciaId: fila.referenciaId,
    tipo: fila.tipo, datos: fila.datos, ahora,
  } as EventoLealtadInput);
  if (fila.version !== EVENTO_VERSION || fila.id !== evento.id) throw new Error('Evento externo inválido');
  const referencia = 'crm-ref-v1-' + createHash('sha256')
    .update(JSON.stringify(['crm-ref-v1', evento.tenantId, evento.referenciaId])).digest('hex');
  // Compra y cupón provienen del contrato de ventas POS en centavos CUP; cashback lleva moneda histórica.
  const datos = evento.tipo === 'COMPRA_COMPLETADA' || evento.tipo === 'cupon_redimido'
    ? { ...evento.datos, moneda: 'CUP' } : { ...evento.datos };
  return { id: evento.id, version: EVENTO_VERSION, tipo: evento.tipo, ocurridoEn: evento.ocurridoEn, referencia, datos };
}
