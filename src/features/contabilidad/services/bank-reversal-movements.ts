import type { Prisma } from '@/generated/prisma/client';

interface BankReversalScope {
  tenantId: string;
  accountId: string;
  currency: string;
  from: Date;
  until: Date;
}

/**
 * @description Recupera los efectos bancarios de conciliaciones eliminadas por una anulación.
 * @param client - Cliente de la transacción que obtiene la evidencia.
 * @param scope - Cuenta, moneda e intervalo de fechas efectivas.
 * @returns Movimientos originales y reversos cuyos efectos caen en el intervalo.
 */
export async function readBankReversalMovements(
  client: Pick<Prisma.TransactionClient, 'evidenciaReversoBancario'>,
  scope: BankReversalScope,
) {
  const range = { gte: scope.from, lt: scope.until };
  const rows = await client.evidenciaReversoBancario.findMany({
    where: {
      tenantId: scope.tenantId,
      cuentaId: scope.accountId,
      OR: [{ fechaOriginal: range }, { fechaReverso: range }],
    },
    orderBy: [{ origenTipo: 'asc' }, { origenId: 'asc' }],
    select: {
      origenTipo: true, origenId: true, moneda: true, montoOriginalFirmado: true,
      fechaOriginal: true, fechaReverso: true,
    },
  });

  return rows.flatMap((row) => {
    const amount = row.montoOriginalFirmado;
    if (row.moneda !== scope.currency || !amount || !amount.isFinite() || amount.isZero() ||
      row.fechaReverso < row.fechaOriginal) {
      throw new Error('Evidencia de reverso bancario no verificable');
    }
    // La clave del original coincide con la del lector de filas vigentes.
    const id = `${row.origenTipo}:${row.origenId}`;
    return [
      { id, at: row.fechaOriginal, delta: amount.toFixed(), currency: row.moneda },
      { id: `reverso:${id}`, at: row.fechaReverso, delta: amount.negated().toFixed(), currency: row.moneda },
    ].filter(({ at }) => at >= scope.from && at < scope.until);
  });
}
