import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@/generated/prisma';
import { getTenantContext } from '@/lib/db/tenant-context';
import { crearEventoLealtad, type EventoLealtadInput } from './evento-lealtad';

/** @description Escribe únicamente dentro de la transacción del negocio.
 * Una repetición idéntica conserva la fila; una identidad en conflicto aborta.
 */
export async function retenerEventoLealtad(
  tx: Prisma.TransactionClient, input: EventoLealtadInput,
): Promise<boolean> {
  if (getTenantContext()?.tenantId !== input.tenantId || !input.tenantId) {
    throw new Error('Contexto de tenant inválido para el evento de lealtad');
  }
  const { ocurridoEn, ...evento } = crearEventoLealtad(input);
  const data = { ...evento, ocurridoEn: new Date(ocurridoEn), estado: 'RETENIDO' };
  const inserted = await tx.eventoLealtadOutbox.createMany({ data, skipDuplicates: true });
  if (inserted.count === 1) return true;

  const previo = await tx.eventoLealtadOutbox.findFirst({
    where: { tenantId: evento.tenantId, id: evento.id },
  });
  if (!previo || previo.tenantId !== evento.tenantId || previo.id !== evento.id
      || previo.tipo !== evento.tipo || previo.version !== evento.version
      || previo.referenciaId !== evento.referenciaId || previo.clienteId !== evento.clienteId
      || previo.ocurridoEn.getTime() !== data.ocurridoEn.getTime()
      || !isDeepStrictEqual(previo.datos, evento.datos)) {
    throw new Error('Identidad del evento de lealtad en conflicto');
  }
  return false;
}
