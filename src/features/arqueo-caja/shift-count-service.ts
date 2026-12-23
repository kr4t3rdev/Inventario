import { prisma } from '@/lib/prisma';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { ActionError } from '@/lib/server-actions';
import type { RealizarArqueoInput } from './schemas';
import { requireOpenShift } from '@/features/turnos-pos/shift-lock';
import { getShiftExpected } from '@/features/turnos-pos/shift-expected';

function calcularTotalCup(conteo: {
	billetes1000Cup: number;
	billetes500Cup: number;
	billetes200Cup: number;
	billetes100Cup: number;
	billetes50Cup: number;
	billetes20Cup: number;
	billetes10Cup: number;
	billetes5Cup: number;
	billetes1Cup: number;
	monedasCup: number;
}): number {
	return (
		conteo.billetes1000Cup * 100000 +
		conteo.billetes500Cup * 50000 +
		conteo.billetes200Cup * 20000 +
		conteo.billetes100Cup * 10000 +
		conteo.billetes50Cup * 5000 +
		conteo.billetes20Cup * 2000 +
		conteo.billetes10Cup * 1000 +
		conteo.billetes5Cup * 500 +
		conteo.billetes1Cup * 100 +
		conteo.monedasCup
	);
}

/**
 * @description Calcula el total en efectivo USD desde el conteo de billetes (en centavos de USD).
 */
function calcularTotalUsd(conteo: {
	billetes100Usd: number;
	billetes50Usd: number;
	billetes20Usd: number;
	billetes10Usd: number;
	billetes5Usd: number;
	billetes1Usd: number;
	monedasUsd: number;
}): number {
	return (
		conteo.billetes100Usd * 10000 +
		conteo.billetes50Usd * 5000 +
		conteo.billetes20Usd * 2000 +
		conteo.billetes10Usd * 1000 +
		conteo.billetes5Usd * 500 +
		conteo.billetes1Usd * 100 +
		conteo.monedasUsd
	);
}


/** @description Both clients persist identical computed evidence under the open-shift row lock. */
export async function registerShiftCount(tenantId: string, userId: string, parsed: RealizarArqueoInput) {
  return prisma.$transaction(async tx => {
    const turno = await requireOpenShift(tx, tenantId, parsed.turnoId);
    const previous = await tx.arqueoCaja.findFirst({ where: { turnoId: turno.id, tenantId } });
    if (previous?.contabilizado) throw new ActionError('No se puede repetir un arqueo contabilizado', 'CONFLICT');
    if (previous && previous.puntoDeVentaId !== turno.puntoDeVentaId) {
      throw new ActionError('Arqueo no pertenece al punto de venta del turno', 'CONFLICT');
    }
    const { esperadoEfectivoCup, esperadoEfectivoUsd, esperadoTarjeta, esperadoTransferencia, esperadoCredito } =
      await getShiftExpected(tx, { ...turno, tenantId });
    const totalEfectivoCup = calcularTotalCup(parsed);
    const totalEfectivoUsd = calcularTotalUsd(parsed);
    const { totalTarjeta, totalTransferencia, totalCredito } = parsed;
    const diferenciaCup = totalEfectivoCup - turno.fondoInicialCup - esperadoEfectivoCup;
    const diferenciaUsd = totalEfectivoUsd - esperadoEfectivoUsd;
    const data = {
      turnoId: parsed.turnoId,
      tenantId,
      puntoDeVentaId: turno.puntoDeVentaId,
      // Conteo CUP
      billetes1000Cup: parsed.billetes1000Cup,
      billetes500Cup: parsed.billetes500Cup,
      billetes200Cup: parsed.billetes200Cup,
      billetes100Cup: parsed.billetes100Cup,
      billetes50Cup: parsed.billetes50Cup,
      billetes20Cup: parsed.billetes20Cup,
      billetes10Cup: parsed.billetes10Cup,
      billetes5Cup: parsed.billetes5Cup,
      billetes1Cup: parsed.billetes1Cup,
      monedasCup: parsed.monedasCup,
      // Conteo USD
      billetes100Usd: parsed.billetes100Usd,
      billetes50Usd: parsed.billetes50Usd,
      billetes20Usd: parsed.billetes20Usd,
      billetes10Usd: parsed.billetes10Usd,
      billetes5Usd: parsed.billetes5Usd,
      billetes1Usd: parsed.billetes1Usd,
      monedasUsd: parsed.monedasUsd,
      // Totales físicos
      totalEfectivoCup,
      totalEfectivoUsd,
      totalTarjeta,
      totalTransferencia,
      totalCredito,
      // Esperados
      esperadoEfectivoCup,
      esperadoEfectivoUsd,
      esperadoTarjeta,
      esperadoTransferencia,
      esperadoCredito,
      // Diferencias
      diferenciaCup,
      diferenciaUsd,
      observaciones: parsed.observaciones ?? null,
    };

    let result;
    if (!previous) {
      result = await tx.arqueoCaja.create({ data });
    } else if (Object.entries(data).every(([key, value]) => previous[key as keyof typeof data] === value)) {
      // An identical count with identical expected totals is an idempotent replay.
      result = previous;
    } else {
      const where = { id: previous.id, tenantId, turnoId: turno.id, contabilizado: false };
      const { count } = await tx.arqueoCaja.updateMany({ where, data });
      if (count !== 1) throw new ActionError('El arqueo cambió o ya fue contabilizado', 'CONFLICT');
      result = await tx.arqueoCaja.findFirstOrThrow({ where });
      const snapshot = (row: typeof previous) => ({
        ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      });
      await AuditLogService.logStrict({
        accion: 'UPDATE', entidad: 'ARQUEO_CAJA', entidadId: previous.id, usuarioId: userId,
        detalles: { tenantId, turnoId: turno.id, anterior: snapshot(previous), posterior: snapshot(result) },
      }, tx);
    }

    if (result !== previous) {
      // Publish the count change on the locked shift itself so SERIALIZABLE
      // writers cannot continue from a snapshot taken before this count.
      await tx.turnoPuntoVenta.update({
        where: { id: turno.id, tenantId, estado: 'ABIERTO' },
        data: { updatedAt: new Date() },
      });
    }
    const advertencia = Math.abs(diferenciaCup) > 50000
      ? `Diferencia de ${(diferenciaCup / 100).toFixed(2)} CUP excede el umbral permitido` : undefined;
    return { arqueo: result, diferencias: { cup: diferenciaCup, usd: diferenciaUsd }, ...(advertencia ? { advertencia } : {}) };
  });
}
