import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { lockShiftRow } from './shift-lock';
import { getShiftExpected } from './shift-expected';
import { compareShiftBalance, describeShiftMismatch } from './shift-balance';

const TURNOS_INCLUDE = {
  puntoDeVenta: { select: { pvId: true, nombre: true, tipoCaja: true } },
  empleado: { select: { empleadoId: true, nombre: true, apellido: true } },
  arqueos: { orderBy: { createdAt: 'desc' }, take: 1 },
  ventas: { select: { total: true } },
  _count: { select: { ventas: true } },
} as const;

/** @description Close under the same row lock acquired by sales, cash counts and refunds. */
export async function closeShift(tenantId: string, turnoId: string) {
  return prisma.$transaction(async tx => {
    await lockShiftRow(tx, tenantId, turnoId);
    const turno = await tx.turnoPuntoVenta.findFirst({
      where: { id: turnoId, tenantId },
      include: { arqueos: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!turno) throw new ActionError('Turno no encontrado', 'NOT_FOUND');
    if (turno.estado !== 'ABIERTO') throw new ActionError('El turno ya está cerrado', 'CONFLICT');
    const arqueo = turno.arqueos[0];
    if (!arqueo) throw new ActionError('Debe realizar el arqueo de caja antes de cerrar el turno', 'NO_ARQUEO');
    const expected = await getShiftExpected(tx, { ...turno, tenantId });
    const saldo = compareShiftBalance(expected, arqueo);
    if (!saldo.coincide) throw new ActionError(describeShiftMismatch(saldo), 'ARQUEO_MISMATCH');
    return tx.turnoPuntoVenta.update({
      where: { id: turnoId, tenantId, estado: 'ABIERTO' },
      data: { estado: 'CERRADO', fechaCierre: new Date() },
      include: TURNOS_INCLUDE,
    });
  });
}
