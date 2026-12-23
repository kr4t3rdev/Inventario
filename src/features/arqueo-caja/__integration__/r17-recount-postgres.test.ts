import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { realizarArqueoAction } from '../actions';
import { cerrarTurnoAction } from '@/features/turnos-pos/actions';
import { POST as mobileCount } from '@/app/api/mobile/pos/turnos/arqueo/route';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const prefix = 'r17-recount-' + randomUUID();
let tenantId = '', userId = '';
const actor = (): AuthenticatedUser => ({
  userId, tenantId, name: prefix, email: prefix + '@test.local', role: 'admin', isActive: true, tenantRole: 'manager',
  planFeatures: { 'turnos-pos': true, 'ventas-pos': true }, permissions: new Set(),
});
beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: actor() }));
});
async function fixture() {
  const pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: randomUUID(), tipoCaja: 'PRINCIPAL' } })).pvId;
  const turno = await prisma.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId: pvId, fondoInicialCup: 10000 } });
  await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id, cantidad: 1, total: 500,
    estado: 'ENTREGADA', metodoPago: 'EFECTIVO', montoEfectivo: 500 } });
  return turno;
}
const count = (turnoId: string, bills: number) => realizarArqueoAction({ turnoId, billetes100Cup: 1, billetes1Cup: bills } as never);
const mobile = (turnoId: string, bills: number) => mobileCount(new Request('http://localhost/api/mobile/pos/turnos/arqueo', {
  method: 'POST', body: JSON.stringify({ turnoId, billetes100Cup: 1, billetes1Cup: bills }),
}));
const row = (turnoId: string) => prisma.arqueoCaja.findFirstOrThrow({ where: { turnoId, tenantId } });
const audits = (id: string) => prisma.auditLog.findMany({ where: { entidad: 'ARQUEO_CAJA', entidadId: id }, orderBy: { createdAt: 'asc' } });
const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('No se alcanzó barrera PostgreSQL');
};
async function blocked(pattern: string) {
  const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
      AND wait_event_type = 'Lock' AND query LIKE ${pattern}
  `;
  return Number(r.n);
}
describe('TLA R17 recuento canónico de arqueos (#62)', () => {
  it('web registra faltante y móvil corrige con un solo ID, auditando ambas evidencias', async () => {
    const turno = await fixture();
    expect((await count(turno.id, 4)).success).toBe(true);
    const original = await row(turno.id);
    expect(original.diferenciaCup).toBe(-100);
    const response = await mobile(turno.id, 5);
    expect(response.ok).toBe(true);
    expect((await response.json()).arqueo.arqueoId).toBe(original.id);
    expect(await prisma.arqueoCaja.count({ where: { turnoId: turno.id, tenantId } })).toBe(1);
    expect(await row(turno.id)).toMatchObject({ id: original.id, totalEfectivoCup: 10500, diferenciaCup: 0, createdAt: original.createdAt });
    const events = await audits(original.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accion: 'UPDATE', usuarioId: userId, detalles: {
      tenantId, turnoId: turno.id, anterior: { totalEfectivoCup: 10400, diferenciaCup: -100 },
      posterior: { totalEfectivoCup: 10500, diferenciaCup: 0 },
    } });
    expect((await count(turno.id, 5)).success).toBe(true);
    expect(await audits(original.id)).toHaveLength(1);
    expect((await cerrarTurnoAction({ turnoId: turno.id })).success).toBe(true);
    expect((await mobile(turno.id, 6)).status).toBe(409);
    expect((await row(turno.id)).totalEfectivoCup).toBe(10500);
  });

  it('un arqueo contabilizado no admite recuento ni sobrescritura', async () => {
    const turno = await fixture();
    expect((await count(turno.id, 4)).success).toBe(true);
    const original = await row(turno.id);
    await prisma.arqueoCaja.update({ where: { id: original.id }, data: { contabilizado: true } });
    expect((await mobile(turno.id, 5)).status).toBe(409);
    expect((await row(turno.id)).totalEfectivoCup).toBe(10400);
    expect(await audits(original.id)).toHaveLength(0);
  });

  it('si falla la auditoría estricta, revierte el recuento real y conserva la fila histórica', async () => {
    const turno = await fixture();
    expect((await count(turno.id, 4)).success).toBe(true);
    const original = await row(turno.id);
    const failingAudit = vi.spyOn(AuditLogService, 'logStrict').mockRejectedValueOnce(new Error('Fallo de auditoría simulado'));
    try {
      expect((await count(turno.id, 5)).success).toBe(false);
      expect(failingAudit).toHaveBeenCalledOnce();
      expect(await row(turno.id)).toEqual(original);
      expect(await audits(original.id)).toHaveLength(0);
    } finally {
      failingAudit.mockRestore();
    }
  });

  it('serializa recuentos simultáneos, conservando una cadena de auditoría continua', async () => {
    const turno = await fixture();
    expect((await count(turno.id, 3)).success).toBe(true);
    const original = await row(turno.id);
    const [a, b] = await Promise.all([count(turno.id, 4), mobile(turno.id, 5)]);
    expect(a.success && b.ok).toBe(true);
    const events = await audits(original.id);
    expect(events).toHaveLength(2);
    const details = events.map(e => e.detalles as { anterior: { totalEfectivoCup: number }; posterior: { totalEfectivoCup: number } });
    // PostgreSQL uses transaction start for now(); concurrent audit timestamps
    // need not encode lock acquisition order. Verify the linked snapshots.
    const first = details.find(d => d.anterior.totalEfectivoCup === 10300);
    expect(first).toBeDefined();
    const second = details.find(d => d !== first);
    expect(second?.anterior.totalEfectivoCup).toBe(first?.posterior.totalEfectivoCup);
    expect((await row(turno.id)).totalEfectivoCup).toBe(second?.posterior.totalEfectivoCup);
    expect(await prisma.arqueoCaja.count({ where: { turnoId: turno.id } })).toBe(1);
  });

  it('recuento discrepante que gana el lock impide cerrar usando el arqueo antiguo', async () => {
    const turno = await fixture();
    expect((await count(turno.id, 5)).success).toBe(true);
    let recounting: Promise<boolean> | undefined, closing: Promise<boolean> | undefined;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE "arqueos_caja" IN SHARE MODE`;
      recounting = count(turno.id, 4).then(r => r.success);
      await waitFor(async () => (await blocked('%arqueos_caja%')) >= 1);
      closing = cerrarTurnoAction({ turnoId: turno.id }).then(r => r.success);
      await waitFor(async () => (await blocked('%turnos_punto_venta%')) >= 1);
    }, { timeout: 15000 });
    expect(await Promise.all([recounting!, closing!])).toEqual([true, false]);
    expect((await row(turno.id)).diferenciaCup).toBe(-100);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('ABIERTO');
  }, 20000);
});
