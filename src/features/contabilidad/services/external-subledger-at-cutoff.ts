import type { Prisma } from '@/generated/prisma/client';
import { readExternalSettlementLedgerAtCutoff } from './external-settlement-ledger-at-cutoff';
import { reconcileInitialSubledgerSettlements } from './initial-subledger-settlement-reconciliation';

/** Reconstruye las partidas iniciales externas a partir del asiento de origen y sus liquidaciones. */
export async function readExternalSubledgerAtCutoff(
  tx: Prisma.TransactionClient,
  tenantId: string,
  corteExclusivo: Date,
) {
  const initialization = await tx.inicializacionContable.findUnique({
    where: { tenantId },
    include: {
      cuentasPorCobrarIniciales: {
        where: { tenantId }, orderBy: { id: 'asc' }, include: { reconciliacionesVenta: {
          where: { tenantId, fechaReconciliacion: { lt: corteExclusivo } },
        } },
      },
      cuentasPorPagarIniciales: {
        where: { tenantId }, orderBy: { cuentaPorPagarId: 'asc' }, include: { pagos: {
          where: { tenantId, fechaPago: { lt: corteExclusivo } },
        } },
      },
    },
  });
  const asientosMayor = await readExternalSettlementLedgerAtCutoff(tx, tenantId, corteExclusivo);
  const cobros = initialization?.cuentasPorCobrarIniciales ?? [];
  const pagos = initialization?.cuentasPorPagarIniciales ?? [];
  if (!initialization && asientosMayor.size === 0) return [];
  const apertura = initialization && await tx.asiento.findUnique({
    where: { tenantId_origenTipo_origenId: {
      tenantId, origenTipo: 'inicializacion_contable', origenId: initialization.idempotencyKey,
    } },
    select: { fecha: true, estado: true, lineas: { where: { tenantId } } },
  });
  if (!apertura || apertura.estado !== 'CONTABILIZADO') {
    throw new Error('Partidas externas sin asiento de inicialización verificable');
  }
  if (apertura.fecha >= corteExclusivo && asientosMayor.size === 0) return [];
  if (apertura.fecha >= corteExclusivo) {
    throw new Error('Liquidación externa anterior a su inicialización');
  }
  const rows = [
    ...cobros.map((row) => ({ ...row, tipo: 'CXC' as const })),
    ...pagos.map((row) => ({ ...row, id: row.cuentaPorPagarId, tipo: 'CXP' as const })),
  ];
  const roles = await tx.cuentaRolTenant.findMany({
    where: { tenantId, rol: { in: ['CXC_CLIENTES', 'CXP_PROVEEDORES', 'DEUDAS_RECIBIDAS'] } },
    select: { rol: true, cuentaId: true },
  });
  const accountByRole = new Map(roles.map(({ rol, cuentaId }) => [rol, cuentaId]));
  const usedLines = new Set<number>();
  for (const row of rows) {
    const rol = row.tipo === 'CXC' ? 'CXC_CLIENTES'
      : row.referenciaInicial?.startsWith('DEUDA:') ? 'DEUDAS_RECIBIDAS' : 'CXP_PROVEEDORES';
    const lines = apertura.lineas.filter((line) =>
      line.cuentaId === accountByRole.get(rol) &&
      line.referencia === `Apertura ${row.referenciaInicial}`,
    );
    const [line] = lines;
    if (!row.referenciaInicial || lines.length !== 1 || usedLines.has(line.orden) ||
      !row.montoDeudaFuncional || line.monedaOriginal !== row.monedaOriginal ||
      !line.montoOriginal.eq(row.montoDeuda) ||
      line.fxEvidenceFingerprint !== row.fxEvidenceFingerprint ||
      !(row.tipo === 'CXC' ? line.debe.minus(line.haber) : line.haber.minus(line.debe))
        .eq(row.montoDeudaFuncional)) {
      throw new Error('Partida externa no coincide con su línea de inicialización');
    }
    usedLines.add(line.orden);
  }
  const controlIds = new Set(accountByRole.values());
  if (apertura.lineas.some(({ cuentaId, orden }) =>
    controlIds.has(cuentaId) && !usedLines.has(orden),
  )) {
    throw new Error('Línea de inicialización sin partida externa verificable');
  }
  const cuentas = rows.map((row) => ({
    tipo: row.tipo, id: row.id, estado: row.estado,
    monedaOriginal: row.monedaOriginal ?? '', monedaFuncional: row.monedaFuncional ?? '',
    montoDeuda: row.montoDeuda.toFixed(),
    montoDeudaFuncional: row.montoDeudaFuncional?.toFixed() ?? '',
    montoPagado: '', montoPagadoFuncional: '',
  }));
  const liquidaciones = [
    ...cobros.flatMap((account) => account.reconciliacionesVenta.map((row) => ({
      ...row, tipo: 'CXC' as const, id: row.reconciliacionId, cuentaId: account.id,
      montoFuncional: row.montoConvertido, fecha: row.fechaReconciliacion,
    }))),
    ...pagos.flatMap((account) => account.pagos.map((row) => ({
      ...row, tipo: 'CXP' as const, id: row.pagoCuentaPorPagarId,
      cuentaId: account.cuentaPorPagarId, fecha: row.fechaPago,
    }))),
  ].map((row) => ({
    ...row, moneda: row.moneda ?? '', montoOriginal: row.monto.toFixed(),
    tasaCambio: row.tasaCambio?.toString(),
    montoFuncional: row.montoFuncional?.toString() ?? '', creadoEn: row.createdAt,
  }));
  if (asientosMayor.size !== liquidaciones.length ||
    liquidaciones.some(({ id, tipo, fecha }) =>
      fecha < apertura.fecha || asientosMayor.get(`${tipo}:${id}`)?.fecha.getTime() !== fecha.getTime(),
    )) {
    throw new Error('Cobertura de liquidaciones externas incompleta al corte');
  }
  const result = reconcileInitialSubledgerSettlements({
    cuentas, liquidaciones, corteExclusivo,
    importesMayor: new Map([...asientosMayor].map(([key, { importe }]) => [key, importe])),
  });
  if (!result.conciliado || !result.saldosAlCorte) {
    throw new Error('Las liquidaciones externas no concilian al corte');
  }
  const balances = new Map(result.saldosAlCorte.map((row) => [row.cuentaId, row]));
  return cuentas.map(({ id, tipo, monedaOriginal, monedaFuncional }) => ({
    ...balances.get(id)!, tipo, monedaOriginal, monedaFuncional,
  }));
}
