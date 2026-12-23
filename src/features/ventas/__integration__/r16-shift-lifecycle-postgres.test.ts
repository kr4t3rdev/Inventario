import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { VentaMutationService } from '../services/venta-mutation-service';
import { cerrarTurnoAction } from '@/features/turnos-pos/actions';
import { realizarArqueoAction } from '@/features/arqueo-caja/actions';
import { POST as closeMobile } from '@/app/api/mobile/pos/turnos/cerrar/route';
import { POST as countMobile } from '@/app/api/mobile/pos/turnos/arqueo/route';
import { GET as expectedMobile } from '@/app/api/mobile/pos/turnos/esperados/route';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', async original => {
  const { AuditLogService } = await original<typeof import('@/lib/services/audit-log-service')>();
  return { AuditLogService: { log: vi.fn(async () => null), logStrict: AuditLogService.logStrict } };
});

const prefix = 'r16-' + randomUUID();
let tenantId = '', userId = '', categoriaId = '', almacenId = '', vendorId = '';
const actor = (): AuthenticatedUser => ({
  userId, tenantId, name: prefix, email: prefix + '@test.local', role: 'admin', isActive: true, tenantRole: 'manager',
  planFeatures: { 'turnos-pos': true, 'ventas-pos': true }, permissions: new Set(),
});
const inTenant = <T>(action: () => Promise<T>) => withTestTenant(tenantId, action);
beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: actor().email, password: 'synthetic-only' } })).userId;
  categoriaId = (await prisma.categoria.create({ data: { tenantId, nombre: prefix } })).catId;
  almacenId = (await prisma.almacen.create({ data: { tenantId, nombre: prefix } })).almacenId;
  vendorId = (await prisma.vendor.create({ data: { tenantId, nombre: prefix } })).vendorId;
  vi.mocked(getCurrentUser).mockImplementation(async () => actor());
  vi.mocked(authenticateUser).mockImplementation(async () => ({ user: actor() }));
});
// These uniquely named fixtures remain in the disposable DB only; FIFO/accounting evidence is not erased.
async function pointWithStock() {
  const pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: randomUUID(), tipoCaja: 'PRINCIPAL' } })).pvId;
  const producto = await prisma.producto.create({ data: { tenantId, nombre: randomUUID(), categoriaId, almacenId,
    precioVenta: 500, precioCosto: 100, stock: 20 } });
  const compra = await prisma.compraDocumento.create({ data: { tenantId, proveedorId: vendorId, formaPago: 'EFECTIVO', estado: 'RECIBIDA', moneda: 'CUP' } });
  await prisma.compraDocumentoItem.create({ data: { tenantId, compraDocumentoId: compra.compraDocumentoId, productoId: producto.id,
    cantidad: 20, precioUnitario: 100, totalLinea: 2000 } });
  await prisma.stockUbicacion.create({ data: { tenantId, productoId: producto.id, tipoUbicacion: 'punto_venta', ubicacionId: pvId,
    cantidad: 20, cantidadDisponible: 20 } });
  return { pvId, productoId: producto.id };
}
async function shift(pvId: string, estado: 'ABIERTO' | 'CERRADO' = 'ABIERTO') {
  return prisma.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId: pvId, estado, fondoInicialCup: 10000, fondoInicialUsd: 0 } });
}
function sell(pvId: string, productoId: string, turnoId?: string) {
  return inTenant(() => VentaMutationService.create({ user: actor(), input: { puntoDeVentaId: pvId, turnoId,
    metodoPago: 'EFECTIVO', montoEfectivo: 500, items: [{ productoId, cantidad: 1, precioUnitario: 500 }] } as never }));
}
async function paidShift(method: 'EFECTIVO' | 'MIXTO' = 'EFECTIVO') {
  const pv = await pointWithStock();
  const turno = await shift(pv.pvId);
  const venta = await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pv.pvId, turnoId: turno.id, cantidad: 1, total: 500,
    estado: 'ENTREGADA', metodoPago: method, montoEfectivo: method === 'MIXTO' ? 300 : 500, montoTransferencia: method === 'MIXTO' ? 200 : null } });
  return { ...pv, turno, venta };
}
const close = (id: string) => cerrarTurnoAction({ turnoId: id });
const mobileClose = async (id: string) => (await closeMobile(new Request('http://localhost/api/mobile/pos/turnos/cerrar', {
  method: 'POST', body: JSON.stringify({ turnoId: id }),
}))).ok;
const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('No se alcanzó barrera PostgreSQL');
};
async function blocked(pattern: string) {
  const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()
      AND wait_event_type = 'Lock' AND query LIKE ${pattern}
  `;
  return Number(row.n);
}
describe('TLA R16 turno, pagos y arqueo reales', () => {
  it.each(['cerrado', 'otro-pos', 'sin-turno', 'otro-tenant'] as const)('53 rechaza turno %s sin venta ni movimiento', async scenario => {
    const { pvId, productoId } = await pointWithStock();
    let turnoId: string | undefined;
    if (scenario === 'cerrado') turnoId = (await shift(pvId, 'CERRADO')).id;
    if (scenario === 'otro-pos') turnoId = (await shift((await pointWithStock()).pvId)).id;
    if (scenario === 'otro-tenant') {
      const foreign = await prisma.tenant.create({ data: { nombre: prefix + '-foreign', slug: prefix + '-foreign' } });
      const pv = await prisma.puntoDeVenta.create({ data: { tenantId: foreign.tenantId, nombre: prefix } });
      turnoId = (await prisma.turnoPuntoVenta.create({ data: { tenantId: foreign.tenantId, puntoDeVentaId: pv.pvId } })).id;
    }
    await expect(sell(pvId, productoId, turnoId)).rejects.toMatchObject({ code: expect.stringMatching(/TURNO|NOT_FOUND|CONFLICT/) });
    expect(await prisma.venta.count({ where: { tenantId, puntoDeVentaId: pvId } })).toBe(0);
    expect((await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } })).cantidad).toBe(20);
  });

  it('54 no puede cerrar con la lectura antigua si entra otra venta', async () => {
    const { pvId, productoId, turno } = await paidShift();
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id, totalEfectivoCup: 10500, esperadoEfectivoCup: 500 } });
    let closing: Promise<boolean> | undefined, selling: Promise<boolean> | undefined;
    let sold = false;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "turnos_punto_venta" WHERE id = ${turno.id} FOR NO KEY UPDATE`;
      closing = close(turno.id).then(r => r.success);
      await waitFor(async () => (await blocked('%turnos_punto_venta%')) >= 1);
      selling = sell(pvId, productoId, turno.id).then(() => true, () => false).then(ok => { sold = true; return ok; });
      await waitFor(async () => sold || (await blocked('%turnos_punto_venta%')) >= 2);
    }, { timeout: 15000 });
    const [closed, soldOk] = await Promise.all([closing!, selling!]);
    expect(closed && soldOk).toBe(false);
    const current = await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } });
    if (current.estado === 'CERRADO') expect(await prisma.venta.count({ where: { turnoId: turno.id } })).toBe(1);
  }, 20000);

  it('54 dos cierres simultáneos tienen un solo ganador', async () => {
    const { pvId, turno } = await paidShift();
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      totalEfectivoCup: 10500, esperadoEfectivoCup: 500 } });
    const outcomes = await Promise.all([close(turno.id), mobileClose(turno.id)]);
    expect(Number(outcomes[0].success) + Number(outcomes[1])).toBe(1);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('CERRADO');
  });

  it('54b cerrar y persistir arqueo no pueden aceptar ambos una discrepancia nueva', async () => {
    const { pvId, turno } = await paidShift();
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id, totalEfectivoCup: 10500, esperadoEfectivoCup: 500 } });
    let counting: Promise<boolean> | undefined, closing: Promise<boolean> | undefined;
    let closed = false;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE "arqueos_caja" IN SHARE MODE`;
      counting = realizarArqueoAction({ turnoId: turno.id, billetes100Cup: 1 } as never).then(r => r.success);
      await waitFor(async () => (await blocked('%arqueos_caja%')) >= 1);
      closing = close(turno.id).then(r => { closed = true; return r.success; });
      await waitFor(async () => closed || (await blocked('%turnos_punto_venta%')) >= 1);
    }, { timeout: 15000 });
    const [countOk, closeOk] = await Promise.all([counting!, closing!]);
    expect(countOk && closeOk).toBe(false);
  }, 20000);

  it.each(['web', 'mobile'] as const)('55 %s rechaza compensación entre efectivo y transferencia', async path => {
    const { pvId, turno } = await paidShift('MIXTO');
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      totalEfectivoCup: 10100, totalTransferencia: 400, esperadoEfectivoCup: 300, esperadoTransferencia: 200 } });
    expect(path === 'web' ? (await close(turno.id)).success : await mobileClose(turno.id)).toBe(false);
    expect((await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } })).estado).toBe('ABIERTO');
  });

  it('55 un faltante USD no es compensable con CUP ni ignorado', async () => {
    const { pvId, turno } = await paidShift();
    await prisma.turnoPuntoVenta.update({ where: { id: turno.id }, data: { fondoInicialUsd: 100 } });
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      totalEfectivoCup: 10500, totalEfectivoUsd: 0, esperadoEfectivoCup: 500, esperadoEfectivoUsd: 100 } });
    expect((await close(turno.id)).success).toBe(false);
  });

  it('56 GET móvil y POST arqueo conservan mixto y reembolso', async () => {
    const { turno, venta } = await paidShift('MIXTO');
    await prisma.devolucionVenta.create({ data: { tenantId, ventaId: venta.ventaId, turnoReembolsoId: turno.id,
      subtotal: 100, descuento: 0, total: 100, montoReembolsado: 100, createdById: userId } });
    const expected = await expectedMobile(new Request('http://localhost/api/mobile/pos/turnos/esperados?turnoId=' + turno.id));
    expect(expected.status).toBe(200);
    const preview = await expected.json();
    const res = await countMobile(new NextRequest('http://localhost/api/mobile/pos/turnos/arqueo', {
      method: 'POST', body: JSON.stringify({ turnoId: turno.id, billetes100Cup: 1, billetes1Cup: 2, totalTransferencia: 200 }),
    }));
    expect(res.status).toBe(201);
    const row = await prisma.arqueoCaja.findFirstOrThrow({ where: { turnoId: turno.id } });
    expect([preview.esperadoEfectivoCup, preview.esperadoTransferencia]).toEqual([200, 200]);
    expect([row.esperadoEfectivoCup, row.esperadoTransferencia, row.diferenciaCup]).toEqual([200, 200, 0]);
  });

  it('58 pedido sin cobro no bloquea cierre de ventas realizadas', async () => {
    const { pvId, turno } = await paidShift();
    await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id, cantidad: 1, total: 700, estado: 'PEDIDO' } });
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      totalEfectivoCup: 10500, esperadoEfectivoCup: 500 } });
    expect((await close(turno.id)).success).toBe(true);
  });
  it('58 una venta a crédito implícita previamente facturada sí pertenece al cuadre', async () => {
    const { pvId, turno } = await paidShift();
    await prisma.venta.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      cantidad: 1, total: 700, estado: 'FACTURADA', metodoPago: 'CREDITO' } });
    await prisma.arqueoCaja.create({ data: { tenantId, puntoDeVentaId: pvId, turnoId: turno.id,
      totalEfectivoCup: 10500, totalCredito: 700, esperadoEfectivoCup: 500, esperadoCredito: 700 } });
    expect((await close(turno.id)).success).toBe(true);
  });

});
