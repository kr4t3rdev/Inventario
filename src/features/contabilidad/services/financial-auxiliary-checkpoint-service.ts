import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

import { hashImmutableFinancialEvidence } from './immutable-financial-evidence';
import { readExternalSubledgerAtCutoff } from './external-subledger-at-cutoff';
import { acquireAccountingTenantLock } from './accounting-tenant-lock-service';
import { readVerifiedBankBalanceAtCutoffInTransaction } from './verified-bank-balance-at-cutoff';
import { readInventoryLedgerValuationAtCutoff } from './inventory-ledger-valuation-at-cutoff';
import { readVerifiedInventoryQuantitiesAtCutoffInTransaction } from './verified-inventory-quantities-at-cutoff';
import { readFinancialControlBalancesAtCutoffInTransaction } from './financial-control-balances-at-cutoff';

type CheckpointErrorCode =
  | 'CUTOFF_EVIDENCE_UNAVAILABLE'
  | 'CHECKPOINT_INTEGRITY_FAILED'
  | 'CHECKPOINT_PAYLOAD_INCOMPLETE';

/** Error esperado al capturar o verificar un checkpoint contable. */
export class FinancialAuxiliaryCheckpointError extends Error {
  /**
   * @description Construye un error tipado de checkpoint.
   * @param {string} message - Mensaje seguro.
   * @param {CheckpointErrorCode} code - Código estable del dominio.
   * @returns {FinancialAuxiliaryCheckpointError} Error tipado.
   */
  constructor(message: string, public readonly code: CheckpointErrorCode) {
    super(message);
    this.name = 'FinancialAuxiliaryCheckpointError';
  }
}

function assertCheckpointIntegrity(
  checkpoint: {
    tenantId: string;
    schemaVersion: number | null;
    cutoffAt: Date;
    capturedAt: Date;
    functionalCurrencyCode: string;
    payload: unknown;
    hashIntegridad: string;
  },
  tenantId: string,
  expectedVersion?: 1 | 3,
): FinancialAuxiliaryCheckpointPayload {
  const payload = checkpoint.payload as FinancialAuxiliaryCheckpointPayload;
  const payloadVersion = payload?.version;
  if (expectedVersion !== undefined && payloadVersion !== expectedVersion) {
    throw new FinancialAuxiliaryCheckpointError(
      'La versión del checkpoint existente no cubre la evidencia solicitada',
      'CHECKPOINT_PAYLOAD_INCOMPLETE',
    );
  }
  if (
    checkpoint.tenantId !== tenantId ||
    hashImmutableFinancialEvidence(checkpoint.payload) !== checkpoint.hashIntegridad ||
    (payloadVersion !== 1 && payloadVersion !== 3) ||
    payload.cutoffAt !== checkpoint.cutoffAt.toISOString() ||
    payload.capturedAt !== checkpoint.capturedAt.toISOString() ||
    payload.functionalCurrency !== checkpoint.functionalCurrencyCode ||
    (payloadVersion === 3 && (
      payload.tenantId !== tenantId ||
      checkpoint.schemaVersion !== 3 ||
      !isCompleteV3CheckpointPayload(payload)
    ))
  ) {
    throw new FinancialAuxiliaryCheckpointError(
      'La integridad del checkpoint contable no es válida',
      'CHECKPOINT_INTEGRITY_FAILED',
    );
  }
  return payload;
}

/** Evidencia mínima inmutable necesaria para servir balance y resultados sin relecturas. */
export interface FinancialAuxiliaryCheckpointPayloadV1 {
  version: 1;
  cutoffAt: string;
  capturedAt: string;
  resultThrough: string;
  functionalCurrency: string;
  balance: unknown;
  result: unknown;
  sourceFingerprints: Record<string, string>;
  appliedFxEvidence: unknown[];
}

export interface FinancialAuxiliaryEvidence {
  sourceId: string;
  sourceType: string;
  status: string;
  identity: Record<string, unknown>;
  originalAmount: string;
  originalCurrency: string;
  functionalAmount: string | null;
  functionalCurrency: string;
  fxEvidence: Record<string, unknown> | null;
  evidenceFingerprint: string;
}

/**
 * @description Lee las partidas auxiliares actuales que respaldan un checkpoint v3.
 * Todas las consultas incluyen el tenant propietario y se ejecutan con el cliente
 * transaccional que ya retiene el lock contable común.
 * @param {{client: Prisma.TransactionClient; tenantId: string; cutoffAt: Date; functionalCurrency: string}} params - Contexto de captura.
 * @returns {Promise<FinancialAuxiliaryCheckpointPayloadV3['auxiliaries']>} Evidencia nativa auditable.
 */
export async function collectFinancialAuxiliaryEvidence(params: {
  client: Prisma.TransactionClient;
  tenantId: string;
  cutoffAt: Date;
  functionalCurrency: string;
}): Promise<FinancialAuxiliaryCheckpointPayloadV3['auxiliaries']> {
  const db = params.client;
  const functionalCurrency = params.functionalCurrency.trim().toUpperCase();
  const bankAccounts = await db.cuentaBancaria.findMany({
    where: { tenantId: params.tenantId, createdAt: { lt: params.cutoffAt } },
    orderBy: { cuentaId: 'asc' },
    select: {
      cuentaId: true, nombreBanco: true, tipoCuenta: true, moneda: true,
      cuentaContableInicialId: true,
    },
  });

  const bankEvidence = await Promise.all(bankAccounts.map(async (account) => {
    const verified = await readVerifiedBankBalanceAtCutoffInTransaction(db, {
      tenantId: params.tenantId,
      accountId: account.cuentaId,
      cutoff: params.cutoffAt,
    });
    return buildAuxiliaryEvidence({
      sourceId: account.cuentaId,
      sourceType: 'BANK_ACCOUNT',
      status: 'ACTIVE',
      identity: {
        bankName: account.nombreBanco,
        accountType: account.tipoCuenta,
        openingSequence: verified.openingSequence,
      },
      originalAmount: verified.balance,
      originalCurrency: account.moneda,
      functionalCurrency,
    });
  }));
  const [inventoryQuantities, inventoryValuation] = await Promise.all([
    readVerifiedInventoryQuantitiesAtCutoffInTransaction(db, {
      tenantId: params.tenantId,
      cutoff: params.cutoffAt,
    }),
    readInventoryLedgerValuationAtCutoff(db, {
      tenantId: params.tenantId,
      cutoff: params.cutoffAt,
    }),
  ]);
  if (inventoryValuation.currency.trim().toUpperCase() !== functionalCurrency) {
    throw new FinancialAuxiliaryCheckpointError(
      'La moneda funcional de la valoración de inventario no coincide con la política del tenant',
      'CUTOFF_EVIDENCE_UNAVAILABLE',
    );
  }
  const inventoryEvidence = [buildAuxiliaryEvidence({
    sourceId: inventoryValuation.accountId,
    sourceType: 'INVENTORY_CONTROL_TOTAL',
    status: 'VERIFIED_AT_CUTOFF',
    identity: {
      quantities: inventoryQuantities,
      valuationBasis: 'POSTED_GENERAL_LEDGER',
    },
    originalAmount: inventoryValuation.amount,
    originalCurrency: inventoryValuation.currency,
    functionalCurrency,
  })];
  const controlBalances = await readFinancialControlBalancesAtCutoffInTransaction(db, {
    tenantId: params.tenantId,
    cutoff: params.cutoffAt,
  });
  const coveredAccountIds = [
    ...bankAccounts.flatMap(({ cuentaContableInicialId }) =>
      cuentaContableInicialId ? [cuentaContableInicialId] : [],
    ),
    inventoryValuation.accountId,
    ...controlBalances.map(({ accountId }) => accountId),
  ];
  if (new Set(coveredAccountIds).size !== coveredAccountIds.length) {
    throw new FinancialAuxiliaryCheckpointError(
      'Una cuenta del mayor está asignada a más de un rubro',
      'CUTOFF_EVIDENCE_UNAVAILABLE',
    );
  }
  const uncovered = await db.asientoLinea.groupBy({
    by: ['cuentaId'],
    where: {
      tenantId: params.tenantId,
      cuentaId: { notIn: coveredAccountIds },
      cuenta: { tenantId: params.tenantId, tipo: { in: ['ACTIVO', 'PASIVO', 'PATRIMONIO'] } },
      asiento: {
        tenantId: params.tenantId, fecha: { lt: params.cutoffAt },
        OR: [{ estado: 'CONTABILIZADO' }, { estado: 'ANULADO', revertidoPorId: { not: null } }],
      },
    },
    _sum: { debe: true, haber: true },
  });
  if (uncovered.some(({ _sum }) => String(_sum.debe ?? 0) !== String(_sum.haber ?? 0))) {
    throw new FinancialAuxiliaryCheckpointError(
      'Hay cuentas del mayor con saldo al corte sin evidencia auxiliar',
      'CUTOFF_EVIDENCE_UNAVAILABLE',
    );
  }
  const externalBalances = await readExternalSubledgerAtCutoff(db, params.tenantId, params.cutoffAt);
  const receivableEvidence = controlBalances
    .filter(({ role }) => new Set([
      'CXC_CLIENTES', 'PRESTAMOS_OTORGADOS', 'ANTICIPOS_PROVEEDORES',
    ]).has(role))
    .map(({ accountId, role, amount }) => buildAuxiliaryEvidence({
      sourceId: accountId,
      sourceType: role === 'CXC_CLIENTES'
        ? 'RECEIVABLE_CONTROL_TOTAL'
        : `${role}_CONTROL_TOTAL`,
      status: 'POSTED_LEDGER_AT_CUTOFF',
      identity: { role, accountId, ...(role === 'CXC_CLIENTES' ? {
        partidasExternas: externalBalances.filter(({ tipo }) => tipo === 'CXC'),
      } : {}) },
      originalAmount: amount,
      originalCurrency: functionalCurrency,
      functionalCurrency,
    }));
  const cashEvidence = controlBalances
    .filter(({ role }) => role === 'CAJA_PRINCIPAL')
    .map(({ accountId, role, amount }) => buildAuxiliaryEvidence({
      sourceId: accountId,
      sourceType: `${role}_CONTROL_TOTAL`,
      status: 'POSTED_LEDGER_AT_CUTOFF',
      identity: { role, accountId },
      originalAmount: amount,
      originalCurrency: functionalCurrency,
      functionalCurrency,
    }));
  const payableEvidence = controlBalances
    .filter(({ role }) => new Set(['CXP_PROVEEDORES', 'ANTICIPOS_CLIENTES']).has(role))
    .map(({ accountId, role, amount }) => buildAuxiliaryEvidence({
      sourceId: accountId,
      sourceType: role === 'CXP_PROVEEDORES'
        ? 'PAYABLE_CONTROL_TOTAL'
        : `${role}_CONTROL_TOTAL`,
      status: 'POSTED_LEDGER_AT_CUTOFF',
      identity: { role, accountId, ...(role === 'CXP_PROVEEDORES' ? {
        partidasExternas: externalBalances.filter(({ tipo }) => tipo === 'CXP'),
      } : {}) },
      originalAmount: amount,
      originalCurrency: functionalCurrency,
      functionalCurrency,
    }));
  const debtEvidence = controlBalances
    .filter(({ role }) => role === 'DEUDAS_RECIBIDAS')
    .map(({ accountId, role, amount }) => buildAuxiliaryEvidence({
      sourceId: accountId,
      sourceType: 'DEBT_CONTROL_TOTAL',
      status: 'POSTED_LEDGER_AT_CUTOFF',
      identity: { role, accountId },
      originalAmount: amount,
      originalCurrency: functionalCurrency,
      functionalCurrency,
    }));
  const capitalEvidence = controlBalances
    .filter(({ role }) => new Set([
      'CAPITAL_SOCIAL', 'RESULTADOS_ACUMULADOS', 'RESULTADO_PERIODO',
    ]).has(role))
    .map(({ accountId, role, amount }) => buildAuxiliaryEvidence({
      sourceId: accountId,
      sourceType: role === 'CAPITAL_SOCIAL'
        ? 'CAPITAL_CONTROL_TOTAL'
        : `${role}_CONTROL_TOTAL`,
      status: 'POSTED_LEDGER_AT_CUTOFF',
      identity: { role, accountId },
      originalAmount: amount,
      originalCurrency: functionalCurrency,
      functionalCurrency,
    }));

  return {
    bankAccounts: [...bankEvidence, ...cashEvidence],
    inventory: inventoryEvidence,
    receivables: receivableEvidence,
    payables: payableEvidence,
    debt: debtEvidence,
    capital: capitalEvidence,
  };
}

export interface FinancialAuxiliaryCheckpointPayloadV3 {
  version: 3;
  tenantId: string;
  cutoffAt: string;
  capturedAt: string;
  resultThrough: string;
  functionalCurrency: string;
  balance: unknown;
  result: unknown;
  sourceFingerprints: Record<string, string>;
  appliedFxEvidence: unknown[];
  auxiliaries: {
    bankAccounts: FinancialAuxiliaryEvidence[];
    inventory: FinancialAuxiliaryEvidence[];
    receivables: FinancialAuxiliaryEvidence[];
    payables: FinancialAuxiliaryEvidence[];
    debt: FinancialAuxiliaryEvidence[];
    capital: FinancialAuxiliaryEvidence[];
  };
}

export type FinancialAuxiliaryCheckpointPayload =
  | FinancialAuxiliaryCheckpointPayloadV1
  | FinancialAuxiliaryCheckpointPayloadV3;

interface CollectedCheckpointEvidence {
  functionalCurrency: string;
  balance: unknown;
  result: unknown;
  resultThrough: string;
  sourceFingerprints: Record<string, string>;
  appliedFxEvidence: unknown[];
  auxiliaries?: FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'];
}

export interface CaptureCheckpointParams {
  tenantId: string;
  capturedBy: string;
  schemaVersion?: 1 | 3;
  requestedCutoffAt?: Date;
  client?: Prisma.TransactionClient;
  collectEvidence: (
    client: Prisma.TransactionClient,
    cutoffAt: Date,
  ) => Promise<CollectedCheckpointEvidence>;
}

/**
 * @description Captura evidencia al corte solicitado o al instante transaccional
 * bajo lock tenant-scoped.
 * @param {CaptureCheckpointParams} params - Tenant, actor y recolector canónico.
 * @returns {Promise<object>} Checkpoint persistido.
 */
export async function captureFinancialAuxiliaryCheckpoint(params: CaptureCheckpointParams) {
  const capture = async (tx: Prisma.TransactionClient) => {
    await acquireAccountingTenantLock(tx, params.tenantId);

    if (params.requestedCutoffAt) {
      const requestedCheckpoint = await tx.financialAuxiliaryCheckpoint.findUnique({
        where: {
          tenantId_cutoffAt: {
            tenantId: params.tenantId,
            cutoffAt: params.requestedCutoffAt,
          },
        },
      });
      if (requestedCheckpoint) {
        assertCheckpointIntegrity(requestedCheckpoint, params.tenantId, params.schemaVersion);
        return requestedCheckpoint;
      }
    }

    const [boundary] = await tx.$queryRaw<Array<{ cutoffAt: Date }>>`
      SELECT transaction_timestamp() AS "cutoffAt"
    `;
    if (!boundary) {
      throw new FinancialAuxiliaryCheckpointError(
        'No se pudo establecer el corte contable actual',
        'CUTOFF_EVIDENCE_UNAVAILABLE',
      );
    }
    if (params.requestedCutoffAt &&
      (!Number.isFinite(params.requestedCutoffAt.getTime()) ||
        params.requestedCutoffAt > boundary.cutoffAt)) {
      throw new FinancialAuxiliaryCheckpointError(
        'El corte solicitado es posterior al límite actual de la transacción',
        'CUTOFF_EVIDENCE_UNAVAILABLE',
      );
    }
    const cutoffAt = params.requestedCutoffAt ?? boundary.cutoffAt;

    const existing = await tx.financialAuxiliaryCheckpoint.findUnique({
      where: {
        tenantId_cutoffAt: {
          tenantId: params.tenantId,
          cutoffAt,
        },
      },
    });
    if (existing) {
      assertCheckpointIntegrity(existing, params.tenantId, params.schemaVersion);
      return existing;
    }

    const evidence = await params.collectEvidence(tx, cutoffAt);
    const [completion] = await tx.$queryRaw<Array<{ capturedAt: Date }>>`
      SELECT clock_timestamp() AS "capturedAt"
    `;
    if (!completion || completion.capturedAt < cutoffAt) {
      throw new FinancialAuxiliaryCheckpointError(
        'La cronología del checkpoint no es válida',
        'CUTOFF_EVIDENCE_UNAVAILABLE',
      );
    }
    const payload = params.schemaVersion === 3
      ? buildV3CheckpointPayload({
          tenantId: params.tenantId,
          cutoffAt,
          capturedAt: completion.capturedAt,
          evidence,
        })
      : {
          version: 1 as const,
          cutoffAt: cutoffAt.toISOString(),
          capturedAt: completion.capturedAt.toISOString(),
          resultThrough: evidence.resultThrough,
          functionalCurrency: evidence.functionalCurrency.trim().toUpperCase(),
          balance: evidence.balance,
          result: evidence.result,
          sourceFingerprints: evidence.sourceFingerprints,
          appliedFxEvidence: evidence.appliedFxEvidence,
        } satisfies FinancialAuxiliaryCheckpointPayloadV1;
    return tx.financialAuxiliaryCheckpoint.create({
      data: {
        tenantId: params.tenantId,
        schemaVersion: params.schemaVersion === 3 ? 3 : undefined,
        cutoffAt,
        capturedAt: completion.capturedAt,
        functionalCurrencyCode: payload.functionalCurrency,
        payload: payload as unknown as Prisma.InputJsonValue,
        hashIntegridad: hashImmutableFinancialEvidence(payload),
        capturedBy: params.capturedBy,
      },
    });
  };

  if (params.client) return capture(params.client);
  return prisma.$transaction(capture, { isolationLevel: 'Serializable' });
}

interface FindCheckpointParams {
  tenantId: string;
  cutoffAt: Date;
}

/**
 * @description Lee un checkpoint por tenant y corte exactos, verificando su hash.
 * @param {FindCheckpointParams} params - Identidad tenant-scoped del checkpoint.
 * @returns {Promise<object | null>} Checkpoint íntegro o null si no existe.
 */
export async function findFinancialAuxiliaryCheckpoint(params: FindCheckpointParams) {
  const checkpoint = await prisma.financialAuxiliaryCheckpoint.findUnique({
    where: {
      tenantId_cutoffAt: {
        tenantId: params.tenantId,
        cutoffAt: params.cutoffAt,
      },
    },
  });
  if (!checkpoint) return null;
  const payload = assertCheckpointIntegrity(checkpoint, params.tenantId);
  return {
    ...checkpoint,
    payload,
  };
}

function buildV3CheckpointPayload(params: {
  tenantId: string;
  cutoffAt: Date;
  capturedAt: Date;
  evidence: CollectedCheckpointEvidence;
}): FinancialAuxiliaryCheckpointPayloadV3 {
  if (!params.evidence.auxiliaries || !isCompleteAuxiliaryGroups(params.evidence.auxiliaries)) {
    throw new FinancialAuxiliaryCheckpointError(
      'La evidencia nativa del checkpoint v3 está incompleta',
      'CHECKPOINT_PAYLOAD_INCOMPLETE',
    );
  }
  const payload: FinancialAuxiliaryCheckpointPayloadV3 = {
    version: 3,
    tenantId: params.tenantId,
    cutoffAt: params.cutoffAt.toISOString(),
    capturedAt: params.capturedAt.toISOString(),
    resultThrough: params.evidence.resultThrough,
    functionalCurrency: params.evidence.functionalCurrency.trim().toUpperCase(),
    balance: params.evidence.balance,
    result: params.evidence.result,
    sourceFingerprints: params.evidence.sourceFingerprints,
    appliedFxEvidence: params.evidence.appliedFxEvidence,
    auxiliaries: params.evidence.auxiliaries,
  };
  if (!isCompleteV3CheckpointPayload(payload)) {
    throw new FinancialAuxiliaryCheckpointError(
      'La evidencia nativa del checkpoint v3 está incompleta',
      'CHECKPOINT_PAYLOAD_INCOMPLETE',
    );
  }
  return payload;
}

function isCompleteV3CheckpointPayload(
  payload: FinancialAuxiliaryCheckpointPayload,
): payload is FinancialAuxiliaryCheckpointPayloadV3 {
  return payload.version === 3 &&
    typeof payload.tenantId === 'string' &&
    isCompleteAuxiliaryGroups(payload.auxiliaries);
}

function isCompleteAuxiliaryGroups(
  auxiliaries: FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'] | undefined,
): auxiliaries is FinancialAuxiliaryCheckpointPayloadV3['auxiliaries'] {
  if (!auxiliaries || typeof auxiliaries !== 'object') return false;
  const groups = [
    auxiliaries.bankAccounts,
    auxiliaries.inventory,
    auxiliaries.receivables,
    auxiliaries.payables,
    auxiliaries.debt,
    auxiliaries.capital,
  ];
  return groups.every((group) => Array.isArray(group) && group.every(isCompleteAuxiliary));
}

function isCompleteAuxiliary(value: unknown): value is FinancialAuxiliaryEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const auxiliary = value as Partial<FinancialAuxiliaryEvidence>;
  return typeof auxiliary.sourceId === 'string' && auxiliary.sourceId.length > 0 &&
    typeof auxiliary.sourceType === 'string' && auxiliary.sourceType.length > 0 &&
    typeof auxiliary.status === 'string' && auxiliary.status.length > 0 &&
    Boolean(auxiliary.identity) && typeof auxiliary.identity === 'object' &&
    typeof auxiliary.originalAmount === 'string' &&
    typeof auxiliary.originalCurrency === 'string' &&
    (auxiliary.functionalAmount === null || typeof auxiliary.functionalAmount === 'string') &&
    typeof auxiliary.functionalCurrency === 'string' &&
    (auxiliary.fxEvidence === null || typeof auxiliary.fxEvidence === 'object') &&
    typeof auxiliary.evidenceFingerprint === 'string' &&
    auxiliary.evidenceFingerprint.length > 0;
}

function buildAuxiliaryEvidence(params: {
  sourceId: string;
  sourceType: string;
  status: string;
  identity: Record<string, unknown>;
  originalAmount: string;
  originalCurrency: string;
  functionalCurrency: string;
}): FinancialAuxiliaryEvidence {
  const originalCurrency = params.originalCurrency.trim().toUpperCase();
  const sameCurrency = originalCurrency === params.functionalCurrency;
  const evidence = {
    sourceId: params.sourceId,
    sourceType: params.sourceType,
    status: params.status,
    identity: params.identity,
    originalAmount: params.originalAmount,
    originalCurrency,
    functionalAmount: sameCurrency ? params.originalAmount : null,
    functionalCurrency: params.functionalCurrency,
    fxEvidence: null,
  };
  return {
    ...evidence,
    evidenceFingerprint: hashImmutableFinancialEvidence(evidence),
  };
}
