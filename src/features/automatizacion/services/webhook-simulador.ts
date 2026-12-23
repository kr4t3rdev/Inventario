import { crearEventoLealtad, type EventoLealtadInput } from './evento-lealtad';
import { generarHMACSignature } from './webhook-dispatcher';

/** @description Transporte de prueba; no admite destinos, ni efectúa entregas. */
export function simularWebhookLealtad(input: EventoLealtadInput, secreto: string) {
  const evento = crearEventoLealtad(input);
  const cuerpo = JSON.stringify(evento);
  return {
    estado: 'SIMULADO' as const,
    eventoId: evento.id,
    cuerpo,
    firma: generarHMACSignature(cuerpo, secreto),
  };
}
