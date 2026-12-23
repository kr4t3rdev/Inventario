import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { EVENTO_VERSION, type EventoLealtadInput } from './evento-lealtad';
import { simularWebhookLealtad } from './webhook-simulador';
import { lockEventoOutbox } from './outbox-evento-lock';
import { ActionError } from '@/lib/server-actions/types';

export interface SimulacionEvento {
  tenantId: string;
  id: string;
  ahora: Date;
}

const DESTINO = 'SIMULADOR_LOCAL';
// Clave pública de fixture; nunca se consulta ni usa una credencial de un webhook real.
const CLAVE_FIXTURE = 'crm-simulacion-local-v1';

/** @description Simula un evento retenido sin entrega externa.
 * Solo persiste estado y metadatos de simulación, no el cuerpo ni la firma.
 */
export async function simularEventoRetenido(
  tx: Prisma.TransactionClient, input: SimulacionEvento,
): Promise<boolean> {
  const { tenantId, id, ahora } = input;
  if (!tenantId || getTenantContext()?.tenantId !== tenantId
      || !/^crm-v1-[a-f0-9]{64}$/.test(id) || !Number.isFinite(ahora.getTime())) {
    throw new Error('Contexto o identidad de simulación inválidos');
  }
  await lockEventoOutbox(tx, tenantId, id);
  const where = { tenantId, id };
  const fila = await tx.eventoLealtadOutbox.findFirst({ where });
  if (!fila || fila.tenantId !== tenantId || fila.id !== id || fila.version !== EVENTO_VERSION) {
    throw new Error('Evento de lealtad no válido para simulación');
  }
  const evento = {
    tenantId, clienteId: fila.clienteId, referenciaId: fila.referenciaId,
    tipo: fila.tipo, datos: fila.datos, ahora: fila.ocurridoEn,
  } as EventoLealtadInput;
  const resultado = simularWebhookLealtad(evento, CLAVE_FIXTURE);
  if (resultado.eventoId !== id) throw new Error('Identidad de evento no válida');

  if (fila.estado === 'SIMULADO' && fila.destinoSimulado === DESTINO && fila.simuladoEn) return false;
  if (fila.estado !== 'RETENIDO' || fila.destinoSimulado !== null || fila.simuladoEn !== null) {
    throw new Error('Estado de evento no válido para simulación');
  }
  const cambio = await tx.eventoLealtadOutbox.updateMany({
    where: { ...where, estado: 'RETENIDO', entregas: { none: {} } },
    data: { estado: 'SIMULADO', simuladoEn: ahora, destinoSimulado: DESTINO },
  });
  if (cambio.count === 1) return true;
  const actual = await tx.eventoLealtadOutbox.findFirst({ where });
  if (actual?.tenantId === tenantId && actual.id === id && actual.estado === 'SIMULADO'
      && actual.destinoSimulado === DESTINO && actual.simuladoEn) return false;
  throw new ActionError('El evento tiene una entrega registrada o ya no está disponible para simular', 'SIMULATION_BLOCKED');
}
