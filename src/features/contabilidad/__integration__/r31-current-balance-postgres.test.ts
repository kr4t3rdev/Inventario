import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import type { Prisma } from '@/generated/prisma/client';

assertDisposableDatabase(process.env);
let prisma: typeof import('@/lib/prisma').prisma;
const asOf = new Date('2026-08-20T12:00:00Z');
const rollback = new Error('QA rollback');

async function fixture(run: (tx: Prisma.TransactionClient, tenantId: string) => Promise<void>) {
  try {
    await prisma.$transaction(async tx => {
      await tx.moneda.upsert({ where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP' }, update: {} });
      const { tenantId } = await tx.tenant.create({ data: { nombre: 'QA R31 balance', slug: randomUUID() } });
      await tx.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: 'qa' } });
      await run(tx, tenantId);
      throw rollback;
    }, { timeout: 30_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function balance(tx: Prisma.TransactionClient, tenantId: string, currentResult = 0, currentResultYear = 2026) {
  const { getCurrentBalance } = await import('@/features/contabilidad/services/current-balance-service');
  return getCurrentBalance({ client: tx, tenantId, asOf, currentResult, currentResultYear });
}

async function inventory(tx: Prisma.TransactionClient, tenantId: string, stock: number, secondCurrency: string, secondState: string) {
  const { catId } = await tx.categoria.create({ data: { tenantId, nombre: randomUUID() } });
  const { almacenId } = await tx.almacen.create({ data: { tenantId, nombre: randomUUID() } });
  const { id: productoId } = await tx.producto.create({ data: {
    tenantId, nombre: randomUUID(), precioCosto: 100, precioVenta: 150, stock,
    categoriaId: catId, almacenId,
  } });
  await tx.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId,
    cantidad: stock, cantidadDisponible: stock } });
  const { vendorId } = await tx.vendor.create({ data: { tenantId, nombre: randomUUID() } });
  const create = async (moneda: string, estado: string, precioUnitario: number, createdAt: Date) => {
    const document = await tx.compraDocumento.create({ data: {
      tenantId, proveedorId: vendorId, formaPago: 'EFECTIVO', moneda, estado, total: precioUnitario,
      items: { create: { tenantId, productoId, cantidad: 1, precioUnitario, totalLinea: precioUnitario, createdAt } },
    }, include: { items: true } });
    return document.items[0].compraDocumentoItemId;
  };
  await create('CUP', 'RECIBIDA', 100, new Date('2026-06-01'));
  return create(secondCurrency, secondState, secondCurrency === 'USD' ? 10 : 300, new Date('2026-06-02'));
}

describe('R31 #233–236 balance actual PostgreSQL aislado', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    prisma = (await import('@/lib/prisma')).prisma;
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity[0], process.env);
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  it('#233 usa el importe funcional de una CxC externa documentada', async () => fixture(async (tx, tenantId) => {
    const { persistInitialReceivables } = await import('@/features/contabilidad/services/initial-receivables-persistence');
    const { clienteId } = await tx.cliente.create({ data: { tenantId, nombre: 'QA' } });
    const { inicializacionId } = await tx.inicializacionContable.create({ data: { tenantId, idempotencyKey: randomUUID(), payloadHash: 'a'.repeat(64) } });
    await persistInitialReceivables(tx, { tenantId, inicializacionId, fechaCorte: '2026-06-01',
      cuentas: [{ referenciaFila: 'fx', clienteId, moneda: 'USD', saldo: '10', tasaCambio: '250' }] });
    expect((await balance(tx, tenantId)).assets.receivables).toBe(2500);
  }));

  it('#234 marca divisa de capa remanente sin mezclar nominal ni estimar la misma unidad', async () => fixture(async (tx, tenantId) => {
    const layer = await inventory(tx, tenantId, 2, 'USD', 'RECIBIDA');
    const result = await balance(tx, tenantId);
    expect(result.assets.inventory).toEqual({ historical: 100, estimated: 0, total: 100 });
    expect(result.coverage.parts).toContainEqual(expect.objectContaining({ source: 'inventory', itemId: layer, issue: 'MISSING_CONVERSION' }));
    expect(result.equation.status).toBe('INCOMPLETO');
  }));

  it('#235 excluye la capa de compra anulada conservando la compra válida', async () => fixture(async (tx, tenantId) => {
    await inventory(tx, tenantId, 1, 'CUP', 'ANULADA');
    expect((await balance(tx, tenantId)).assets.inventory).toEqual({ historical: 100, estimated: 0, total: 100 });
  }));

  it('#236 conserva el resultado de cierre anual V3 aprobado por el servicio real', async () => fixture(async (tx, tenantId) => {
    const { captureFinancialSnapshotV3, approveFinancialSnapshotV3 } = await import('@/features/contabilidad/services/financial-snapshot-v3-service');
    const fechaInicio = new Date('2025-01-01T05:00:00Z');
    const cutoffAt = new Date('2026-01-01T05:00:00Z');
    const { periodoId } = await tx.periodoContable.create({ data: { tenantId, tipo: 'ANUAL', fechaInicio, fechaFin: new Date(cutoffAt.getTime() - 1) } });
    const captured = await captureFinancialSnapshotV3({ tenantId, periodoId, version: 1, cutoffAt, capturedAt: new Date('2026-01-02T12:00:00Z'),
      canonicalContractVersion: 'financial-report.v3', range: { gte: fechaInicio.toISOString(), lt: cutoffAt.toISOString() },
      functionalCurrency: 'CUP', balance: {}, result: { annual: { reconciledResult: 125 } }, cashFlow: {}, coverage: {},
      provenance: { appliedFxEvidence: [], sourceFingerprints: {} } }, tx);
    const approvedAt = new Date('2026-01-02T13:00:00Z');
    const approved = await approveFinancialSnapshotV3({ tenantId, snapshotId: captured.snapshotId, approvedAt, approvedBy: 'qa' }, tx);
    await tx.periodoContable.update({ where: { periodoId }, data: { estado: 'APROBADO', aprobadoAt: approvedAt, aprobadoPor: 'qa',
      resumenJson: approved.resumenJson as Prisma.InputJsonValue, hashIntegridad: approved.hashIntegridad } });
    const result = await balance(tx, tenantId, 125, 2025);
    expect(result.equity.retainedEarnings).toBe(125);
    expect(result.equity.currentResult).toBe(0);
  }));
});
