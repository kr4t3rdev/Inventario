import { Prisma } from '@/generated/prisma/client';

const TREASURY_TYPES = ['RECEPCION', 'ENTREGA', 'DEVOLUCION', 'REINTEGRO'];

interface BankAdvanceScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Recupera los movimientos de anticipo que afectaron la cuenta bancaria.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo de fechas efectivas.
 * @returns Movimientos fechados por el asiento original, sin aplicaciones de anticipos.
 */
export async function readBankAdvanceMovements(
  client: {
    anticipoMovimiento: Pick<Prisma.TransactionClient['anticipoMovimiento'], 'findMany'>;
    asiento: Pick<Prisma.TransactionClient['asiento'], 'findMany'>;
  },
  scope: BankAdvanceScope,
) {
  const rows = await client.anticipoMovimiento.findMany({
    where: {
      cuentaId: scope.accountId,
      anticipo: { tenantId: scope.tenantId },
      tipoMovimiento: { in: TREASURY_TYPES },
    },
    orderBy: { movimientoId: 'asc' },
    select: { movimientoId: true, tipoMovimiento: true, monto: true, moneda: true },
  });
  if (!rows.length) return [];

  // La fecha de creación puede ser posterior a la fecha contable de una apertura.
  const entries = await client.asiento.findMany({
    where: {
      tenantId: scope.tenantId,
      origenTipo: 'anticipo_movimiento',
      origenId: { in: rows.map((row) => row.movimientoId) },
    },
    select: { origenId: true, fecha: true, estado: true, replayRunId: true },
  });
  const byOrigin = new Map(entries.map((entry) => [entry.origenId, entry]));

  return rows.flatMap((row) => {
    const entry = byOrigin.get(row.movimientoId);
    if (!entry || entry.estado !== 'CONTABILIZADO' || entry.replayRunId !== null) {
      throw new Error('Fecha efectiva del anticipo bancario no verificable');
    }
    if (entry.fecha < scope.from || entry.fecha >= scope.until) return [];
    const amount = new Prisma.Decimal(row.monto);
    if (row.moneda !== scope.currency || !amount.isFinite() || !amount.gt(0)) {
      throw new Error('Importe bancario del anticipo no verificable');
    }
    const debit = row.tipoMovimiento === 'ENTREGA' || row.tipoMovimiento === 'DEVOLUCION';
    return [{
      id: `anticipo:${row.movimientoId}`,
      at: entry.fecha,
      delta: (debit ? amount.negated() : amount).toFixed(),
      currency: row.moneda,
    }];
  });
}
