import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { integrarArqueosEnPeriodoAction } from '../actions-periodos';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const prefix = 'r17-period-' + randomUUID();
const date = new Date('2098-07-15T12:00:00Z');
const original = { origen: 'SALDOS_INIT', evidencia: { hash: 'intacta' } };
let userId = '';

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  userId = (await prisma.user.create({ data: { email: prefix + '@test.local', name: prefix, password: 'synthetic-only' } })).userId;
});

async function fixture(estado: 'ABIERTO' | 'CERRADO' = 'ABIERTO') {
  const key = prefix + randomUUID();
  const { tenantId } = await prisma.tenant.create({ data: { nombre: key, slug: key } });
  const { pvId } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: key, tipoCaja: 'PRINCIPAL' } });
  const { periodoId } = await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado,
    fechaInicio: new Date('2098-07-01T00:00:00Z'), fechaFin: new Date('2098-07-31T23:59:59Z') } });
  await prisma.aperturaPeriodo.create({ data: { tenantId, periodoId, detalleJson: original } });
  const actor: AuthenticatedUser = { userId, tenantId, role: 'admin', name: prefix, email: prefix + '@test.local',
    isActive: true, tenantRole: 'manager', planFeatures: { contabilidad: true }, permissions: new Set() };
  vi.mocked(getCurrentUser).mockImplementation(async () => actor);
  const count = async (total: number, estadoTurno: 'ABIERTO' | 'CERRADO' = 'CERRADO') => {
    const turno = await prisma.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId: pvId, estado: estadoTurno,
      fechaApertura: date, fechaCierre: estadoTurno === 'CERRADO' ? date : null } });
    return prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id, createdAt: date,
      totalEfectivoCup: total, esperadoEfectivoCup: total } });
  };
  const opening = () => prisma.aperturaPeriodo.findUniqueOrThrow({ where: { periodoId } });
  const integrate = () => integrarArqueosEnPeriodoAction(periodoId);
  return { tenantId, pvId, periodoId, count, opening, integrate };
}
const counted = (id: string) => prisma.arqueoCaja.findUniqueOrThrow({ where: { id } }).then(row => row.contabilizado);

describe('R17 #63–65 integración real de arqueos', () => {
  it('#63 dos lotes sucesivos preservan la apertura y ambos identificadores; el replay no altera nada', async () => {
    const f = await fixture();
    const a = await f.count(400);
    expect((await f.integrate()).success).toBe(true);
    const b = await f.count(500);
    expect((await f.integrate()).success).toBe(true);
    const detail = (await f.opening()).detalleJson;
    expect(detail).toEqual(expect.objectContaining({ ...original, arqueos: [
      expect.objectContaining({ arqueoId: a.id, totalEfectivoCup: 400 }),
      expect.objectContaining({ arqueoId: b.id, totalEfectivoCup: 500 }),
    ] }));
    expect(await counted(a.id)).toBe(true);
    expect(await counted(b.id)).toBe(true);
    expect(await f.integrate()).toMatchObject({ success: true, data: { arqueosIntegrados: 0 } });
    expect((await f.opening()).detalleJson).toEqual(detail);
  });

  it('#64 fallo real de actualización del arqueo revierte el detalle junto con la marca', async () => {
    const f = await fixture();
    const a = await f.count(400);
    const suffix = randomUUID().replaceAll('-', '');
    // El trigger se instala exclusivamente en la base descartable y sólo falla para el ID de esta prueba.
    expect(a.id).toMatch(/^[a-zA-Z0-9_-]+$/);
    const fn = 'r17_arqueo_fail_fn_' + suffix;
    const trigger = 'r17_arqueo_fail_' + suffix;
    try {
      await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fn}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'r17 injected failure'; END $$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE UPDATE ON "arqueos_caja"
        FOR EACH ROW WHEN (NEW.id = '${a.id}' AND NEW.contabilizado) EXECUTE FUNCTION "${fn}"()`);
      expect((await f.integrate()).success).toBe(false);
      expect(await counted(a.id)).toBe(false);
      expect((await f.opening()).detalleJson).toEqual(original);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}" ON "arqueos_caja"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fn}"()`);
    }
  });

  it('#64 sólo integra una vez el arqueo cerrado con dos llamadas simultáneas; deja abierto pendiente', async () => {
    const f = await fixture();
    const a = await f.count(400);
    const open = await f.count(900, 'ABIERTO');
    const results = await Promise.all([f.integrate(), f.integrate()]);
    expect(results.every(r => r.success)).toBe(true);
    expect(results.map(r => r.success ? r.data?.arqueosIntegrados : -1).sort()).toEqual([0, 1]);
    expect(await counted(a.id)).toBe(true);
    expect(await counted(open.id)).toBe(false);
    expect((await f.opening()).detalleJson).toEqual(expect.objectContaining({ arqueos: [expect.objectContaining({ arqueoId: a.id })] }));
  });

  it('#64 periodo cerrado no acepta integración ni cambios de evidencia', async () => {
    const f = await fixture('CERRADO');
    const a = await f.count(400);
    expect((await f.integrate()).success).toBe(false);
    expect(await counted(a.id)).toBe(false);
    expect((await f.opening()).detalleJson).toEqual(original);
  });

  it('#65 agrega ventas vigentes y excluye anuladas, pedidos, borradas y ajenas', async () => {
    const f = await fixture();
    await f.count(400);
    const other = await prisma.tenant.create({ data: { nombre: prefix + '-other', slug: prefix + '-other' } });
    const otherPv = await prisma.puntoDeVenta.create({ data: { tenantId: other.tenantId, nombre: prefix + '-other-pv' } });
    const base = { tenantId: f.tenantId, puntoDeVentaId: f.pvId, cantidad: 1, createdAt: date, metodoPago: 'EFECTIVO' as const };
    await prisma.venta.createMany({ data: [
      { ...base, estado: 'ENTREGADA', total: 500, montoEfectivo: 500 },
      { ...base, estado: 'ANULADA', total: 700, montoEfectivo: 700 },
      { ...base, estado: 'PEDIDO', total: 800, montoEfectivo: 800 },
      { ...base, estado: 'FACTURADA', deletedAt: date, total: 900, montoEfectivo: 900 },
      { ...base, tenantId: other.tenantId, puntoDeVentaId: otherPv.pvId, estado: 'ENTREGADA', total: 600, montoEfectivo: 600 },
    ] });
    expect((await f.integrate()).success).toBe(true);
    expect((await f.opening()).detalleJson).toEqual(expect.objectContaining({ ventasPorMetodoPago: { efectivo: 500 } }));
  });
});
