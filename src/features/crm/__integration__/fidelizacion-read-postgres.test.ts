import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getSegmentosDeClienteAction, buscarDuplicadosAction } from '../actions';
import { getClienteLealtadAction, getHistorialPuntosAction, getProgramaLealtadAction } from '@/features/lealtad/actions';
import { getCuponesAction } from '@/features/cupones/actions';
import { getClienteAnalyticsAction, getSegmentoDistribucionAction, getTopClientesCLVAction, getClientesChurnRiskAction, getCohortesAction } from '@/features/cliente-analytics/actions';
import { getChurnTrendAction } from '@/features/fidelizacion-dashboard/actions';

vi.mock('@/lib/server-actions/get-current-user');
assertDisposableDatabase(process.env);
let db: PrismaClient;
let verified = false;
const tenants = [crypto.randomUUID(), crypto.randomUUID()];
const clients = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const programs = [crypto.randomUUID(), crypto.randomUUID()];
const segments = [crypto.randomUUID(), crypto.randomUUID()];

beforeAll(async () => {
  const { createPrismaClient } = await import('@/lib/db/create-prisma-client');
  db = createPrismaClient();
  const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  vi.stubEnv('TENANT_ISOLATION_MODE', 'enforce');
  for (const [i, tenantId] of tenants.entries()) {
    await db.tenant.create({ data: { tenantId, nombre: 'Fidelización fixture' } });
    await db.cliente.create({ data: { tenantId, clienteId: clients[i], nombre: 'Cliente fixture', email: `fixture-${i}@example.invalid`, telefono: '5550001' } });
    await db.programaLealtad.create({ data: { tenantId, programaId: programs[i], nombre: `Programa ${i}` } });
    await db.segmentoCliente.create({ data: { tenantId, segmentoId: segments[i], nombre: `Segmento ${i}`, tipo: 'MANUAL', reglas: {} } });
    await db.cupon.create({ data: { tenantId, codigo: `CUPON-${i}`, tipo: 'PORCENTAJE', valor: 10, validoDesde: new Date(0) } });
  }
  await db.cliente.create({ data: { tenantId: tenants[0], clienteId: clients[2], nombre: 'Cliente fixture', email: 'fixture-2@example.invalid', telefono: '5550001' } });
  await db.clienteSegmento.createMany({ data: [
    { tenantId: tenants[0], clienteId: clients[0], segmentoId: segments[0], asignadoPor: 'MANUAL' },
    { tenantId: tenants[0], clienteId: clients[0], segmentoId: segments[1], asignadoPor: 'MANUAL' },
    { tenantId: tenants[0], clienteId: clients[1], segmentoId: segments[0], asignadoPor: 'MANUAL' },
  ] });
  await db.clienteLealtad.createMany({ data: [
    { tenantId: tenants[0], clienteId: clients[0], programaId: programs[0], saldoPuntos: 25 },
    { tenantId: tenants[0], clienteId: clients[1], programaId: programs[0], saldoPuntos: 99 },
    { tenantId: tenants[0], clienteId: clients[2], programaId: programs[1], saldoPuntos: 99 },
  ] });
  await db.historialPuntos.createMany({ data: [
    { tenantId: tenants[0], clienteId: clients[0], programaId: programs[0], puntos: 25, tipo: 'COMPRA', saldoAcumulado: 25 },
    { tenantId: tenants[0], clienteId: clients[0], programaId: programs[1], puntos: 99, tipo: 'COMPRA', saldoAcumulado: 99 },
  ] });
  await db.clienteAnalytics.createMany({ data: [
    { tenantId: tenants[0], clienteId: clients[0], segmentoRfm: 'Loyal', clv: 70, probabilidadChurn: 0.7 },
    { tenantId: tenants[0], clienteId: clients[1], segmentoRfm: 'Foreign', clv: 999, probabilidadChurn: 0.99 },
  ] });
  await db.cohorteAnalytics.createMany({ data: tenants.map((tenantId, index) => ({
    tenantId, periodo: '2026-Q2', canalAdquisicion: 'TODOS', totalClientes: index ? 999 : 8,
    retencionMes1: 25, retencionMes2: 0, retencionMes3: null,
  })) });
  vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'fixture', tenantId: tenants[0], role: 'regularUser', isActive: true,
    planFeatures: { 'crm-cdp': true, 'crm-segmentacion': true, 'lealtad-programa': true, 'cupones-promociones': true,
      'cliente-analytics': true, 'cliente-churn': true, 'fidelizacion-dashboard': true },
    permissions: new Set(['operaciones.cupones.gestionar']) } as never);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    if (verified) {
      const where = { tenantId: { in: tenants } };
      await db.clienteAnalytics.deleteMany({ where });
      await db.cohorteAnalytics.deleteMany({ where });
      await db.historialPuntos.deleteMany({ where });
      await db.clienteLealtad.deleteMany({ where });
      await db.clienteSegmento.deleteMany({ where });
      await db.programaLealtad.deleteMany({ where });
      await db.segmentoCliente.deleteMany({ where });
      await db.cupon.deleteMany({ where });
      await db.cliente.deleteMany({ where });
      await db.tenant.deleteMany({ where });
    }
  } finally { await db?.$disconnect(); }
});

describe('lecturas de fidelización en PostgreSQL desechable', () => {
  it('oculta segmentos y perfiles con relaciones a otro tenant', async () => {
    const result = await getSegmentosDeClienteAction(clients[0]);
    expect(result).toMatchObject({ success: true, data: [{ segmento: { nombre: 'Segmento 0' } }] });
    expect(await getSegmentosDeClienteAction(clients[1])).toMatchObject({ success: true, data: [] });
    expect(await getClienteLealtadAction(clients[0])).toMatchObject({ success: true, data: { saldoPuntos: 25 } });
    expect(await getClienteLealtadAction(clients[1])).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(await getClienteLealtadAction(clients[2])).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(await getHistorialPuntosAction(clients[0])).toMatchObject({ success: true, data: [{ puntos: 25 }] });
    expect(await getHistorialPuntosAction(clients[1])).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });

  it('analítica verifica la relación cliente-tenant y las unidades persistidas', async () => {
    expect(await getSegmentoDistribucionAction()).toMatchObject({ success: true, data: [{ segmento: 'Loyal', count: 1 }] });
    expect(await getTopClientesCLVAction({ topN: 10 })).toMatchObject({ success: true, data: [{ clienteId: clients[0], clv: 70 }] });
    expect(await getClientesChurnRiskAction({ riesgo: 'medio' })).toMatchObject({ success: true, data: [{ clienteId: clients[0], probabilidadChurn: 0.7 }] });
    expect(await getClienteAnalyticsAction(clients[1])).toEqual({ success: true, data: null });
    expect(await getCohortesAction()).toMatchObject({ success: true, data: [{
      periodo: '2026-Q2', canalAdquisicion: null, totalClientes: 8, retencionMes1: 25, retencionMes2: 0, retencionMes3: null,
    }] });
    expect(await getChurnTrendAction()).toMatchObject({ success: false, error: { code: 'FEATURE_DISABLED' } });
  });

  it('lector autorizado ve programa y cupón propios, duplicados sin datos de contacto', async () => {
    expect(await getProgramaLealtadAction()).toMatchObject({ success: true, data: { nombre: 'Programa 0' } });
    const user = await getCurrentUser();
    vi.mocked(getCurrentUser).mockResolvedValueOnce({ ...user, permissions: new Set(['ventas.venta.registrar']) } as never);
    expect(await getCuponesAction()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(await getCuponesAction()).toMatchObject({ success: true, data: [{ codigo: 'CUPON-0' }] });
    const duplicados = await buscarDuplicadosAction();
    expect(duplicados).toMatchObject({ success: true, data: [{ clienteA: { nombre: 'Cliente fixture' }, clienteB: { nombre: 'Cliente fixture' } }] });
    expect(JSON.stringify(duplicados)).not.toContain('@example.invalid');
    expect(JSON.stringify(duplicados)).not.toContain(clients[1]);
    expect(JSON.stringify(duplicados)).not.toContain('5550001');
  });
});
