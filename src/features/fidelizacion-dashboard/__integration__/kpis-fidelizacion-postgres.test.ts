import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { getFidelizacionKPIsAction, getTierDistribucionAction, getRedemptionTrendAction } from '../actions';

vi.mock('@/lib/server-actions/get-current-user');
assertDisposableDatabase(process.env);
const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
const now = new Date();
const mes = (offset: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
const ids = (tenantId: string) => ({ tenantId, clienteId: tenantId + '-cliente', programaId: tenantId + '-programa' });
let verified = false;

function autenticar(tenantId: string) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: 'actor-sintetico', tenantId, role: 'manager', tenantRole: 'manager',
    isActive: true, permissions: new Set(), planFeatures: { 'fidelizacion-dashboard': true },
  } as never);
}

describe('KPIs, niveles y canjes de fidelización en PostgreSQL', () => {
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    verified = true;
    for (const tenantId of [a, b]) await withTestTenant(tenantId, async () => {
      const { clienteId, programaId } = ids(tenantId);
      await prisma.tenant.create({ data: { tenantId, nombre: 'KPI test' } });
      await prisma.cliente.create({ data: { tenantId, clienteId, nombre: 'Cliente sintético' } });
      await prisma.programaLealtad.create({ data: { tenantId, programaId, nombre: 'KPI test', puntosPorPeso: 1 } });
      await prisma.clienteLealtad.create({ data: { ...ids(tenantId), tierActual: tenantId === a ? 'Plata' : 'Oro',
        puntosGanados: 120, puntosCanjeados: 30, saldoPuntos: 60 } });
      await prisma.clienteAnalytics.create({ data: { tenantId, clienteId, totalCompras: tenantId === a ? 2 : 1,
        diasDesdeUltima: 90, ticketPromedio: 300, clv: 7 } });
    });
    const registrar = (tenantId: string, rows: [string, number, number][]) =>
      withTestTenant(tenantId, async () => prisma.historialPuntos.createMany({ data: rows.map(([tipo, puntos, offset]) => ({
        ...ids(tenantId), tipo, puntos, saldoAcumulado: 0, createdAt: mes(offset),
      })) }));
    await registrar(a, [['COMPRA', 100, 0], ['CASHBACK', 20, 0], ['CANJE', -30, 0],
      ['REVERSO_COMPRA', -10, 0], ['REVERSO_CASHBACK', -7, 0], ['MANUAL', -8, 0], ['EXPIRACION', -9, 0],
      ['MANUAL', 5, -5], ['COMPRA', 300, -6], ['COMPRA', 500, 1]]);
    await registrar(b, [['COMPRA', 999, 0], ['CANJE', -500, 0]]);
  });

  afterAll(async () => {
    try {
      if (verified) for (const tenantId of [a, b]) await withTestTenant(tenantId, async () => {
        await prisma.historialPuntos.deleteMany({ where: { tenantId } });
        await prisma.clienteAnalytics.deleteMany({ where: { tenantId } });
        await prisma.clienteLealtad.deleteMany({ where: { tenantId } });
        await prisma.programaLealtad.deleteMany({ where: { tenantId } });
        await prisma.cliente.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { tenantId } });
      });
    } finally { await prisma.$disconnect(); }
  });

  it('lee el resumen real de la empresa sin tratar los puntos históricos como saldo', async () => {
    autenticar(a);
    expect(await getFidelizacionKPIsAction()).toMatchObject({ success: true, data: {
      totalClientes: 1, clientesConLealtad: 1, repeatPurchaseRate: 1, churnRate: 1,
      redemptionRate: 0.25, breakage: 90, clvPromedio: 7, aovPromedio: 300,
    } });
  });

  it('agrupa niveles de su empresa con el modelo Prisma real', async () => {
    autenticar(a);
    expect(await getTierDistribucionAction()).toEqual({ success: true, data: [{ tier: 'Plata', count: 1 }] });
    autenticar(b);
    expect(await getTierDistribucionAction()).toEqual({ success: true, data: [{ tier: 'Oro', count: 1 }] });
  });

  it('solo cuenta canjes reales; excluye reversos, expiración, ajustes negativos y otros periodos', async () => {
    autenticar(a);
    expect(await getRedemptionTrendAction()).toEqual({ success: true, data: [
      { mes: mes(0).toISOString().slice(0, 7), canjeados: 30, ganados: 120 },
      { mes: mes(-5).toISOString().slice(0, 7), canjeados: 0, ganados: 5 },
    ] });
  });
});
