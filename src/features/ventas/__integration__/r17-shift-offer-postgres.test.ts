import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { authenticateUser, type AuthenticatedUser } from '@/lib/auth-middleware';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { VentaMutationService } from '../services/venta-mutation-service';
import { abrirTurnoAction, cerrarTurnoAction, getOrCreateTurnoActivo } from '@/features/turnos-pos/actions';
import { POST as openMobile } from '@/app/api/mobile/pos/turnos/route';
import { facturarOfertaAction } from '@/features/ofertas/actions';
import { facturarOfertaWorkflow } from '@/features/ofertas/services/facturar-oferta-workflow';
import { lockOferta } from '@/features/ofertas/lib/oferta-lock';
import { VentaLifecycleService } from '../services/venta-lifecycle-service';
import { realizarArqueoAction } from '@/features/arqueo-caja/actions';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const prefix = 'r17-lifecycle-' + randomUUID();
let tenantId = '', userId = '', categoriaId = '', almacenId = '', vendorId = '';
const actor = (): AuthenticatedUser => ({
  userId, tenantId, name: prefix, email: prefix + '@test.local', role: 'admin', isActive: true, tenantRole: 'manager',
  planFeatures: { 'turnos-pos': true, 'ventas-pos': true, ofertas: true, 'cuentas-cobrar': true, facturacion: true }, permissions: new Set(),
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

describe('R17 lifecycle regressions against PostgreSQL', () => {
  it('59 count must not retain a sale cancelled concurrently', async () => {
    const { pvId, productoId } = await pointWithStock();
    const turno = await shift(pvId);
    const venta = await sell(pvId, productoId, turno.id);
    if (!venta) throw new Error('Venta fixture missing');
    let cancellation!: Promise<boolean>, count!: Promise<boolean>;
    let countDone = false;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Producto" WHERE id = ${productoId} FOR NO KEY UPDATE`;
      cancellation = inTenant(() => VentaLifecycleService.anularVentaPorEstado({
        ventaId: venta.ventaId, motivo: 'prueba R17', user: actor(),
      })).then(() => true, () => false);
      await waitFor(async () => (await blocked('%"Producto"%FOR NO KEY UPDATE%')) >= 1);
      count = realizarArqueoAction({ turnoId: turno.id, billetes100Cup: 1, billetes5Cup: 1 } as never)
        .then(r => { countDone = true; return r.success; });
      await waitFor(async () => countDone || (await blocked('%turnos_punto_venta%')) >= 1);
    }, { timeout: 15000 });
    expect(await cancellation).toBe(true);
    expect(await count).toBe(true);
    const persisted = await prisma.arqueoCaja.findFirstOrThrow({ where: { turnoId: turno.id } });
    expect(persisted.esperadoEfectivoCup).toBe(0);
    expect((await prisma.venta.findUniqueOrThrow({ where: { ventaId: venta.ventaId } })).estado).toBe('ANULADA');
  }, 20000);

  it('59 count wins: cancellation must fail without restoring inventory', async () => {
    const { pvId, productoId } = await pointWithStock();
    const turno = await shift(pvId);
    const venta = await sell(pvId, productoId, turno.id);
    if (!venta) throw new Error('Venta fixture missing');
    let cancellation!: Promise<boolean>, count!: Promise<boolean>;
    let cancelled = false;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE "arqueos_caja" IN SHARE MODE`;
      count = realizarArqueoAction({ turnoId: turno.id, billetes100Cup: 1, billetes5Cup: 1 } as never).then(r => r.success);
      await waitFor(async () => (await blocked('%arqueos_caja%')) >= 1);
      cancellation = inTenant(() => VentaLifecycleService.anularVentaPorEstado({ ventaId: venta.ventaId, user: actor() }))
        .then(() => true, () => false).then(r => { cancelled = true; return r; });
      await waitFor(async () => cancelled || (await blocked('%turnos_punto_venta%')) >= 1);
    }, { timeout: 15000 });
    expect(await count).toBe(true);
    expect(await cancellation).toBe(false);
    expect((await prisma.venta.findUniqueOrThrow({ where: { ventaId: venta.ventaId } })).estado).not.toBe('ANULADA');
    expect((await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } })).cantidad).toBe(19);
  }, 20000);

  async function offerFixture() {
    const pv = await pointWithStock();
    const turno = await shift(pv.pvId);
    const clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: randomUUID() } })).clienteId;
    const items = [{ productoId: pv.productoId, cantidad: 1, precioUnitario: 500, total: 500 }];
    const oferta = await prisma.oferta.create({ data: { tenantId, clienteId, numeroOferta: randomUUID(),
      estado: 'ACEPTADA', subtotal: 500, total: 500, items: { create: items } } });
    return { ...pv, turno, clienteId, items, oferta };
  }

  it('60 direct workflow must reject explicit closed shift before invoice, stock or offer effects', async () => {
    const { pvId, productoId, turno, clienteId, oferta, items } = await offerFixture();
    await prisma.turnoPuntoVenta.update({ where: { id: turno.id }, data: { estado: 'CERRADO', fechaCierre: new Date() } });
    await expect(inTenant(() => prisma.$transaction(tx => facturarOfertaWorkflow(tx, {
      tenantId, ofertaId: oferta.id, clienteId, puntoDeVentaId: pvId, turnoId: turno.id, usuarioId: userId,
      subtotal: 500, impuestos: 0, total: 500, items, tipoVencimiento: 'plazo',
    })))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.venta.count({ where: { tenantId, ofertaId: oferta.id } })).toBe(0);
    expect((await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: pvId } })).cantidad).toBe(20);
  });

  it('60 offer invoice and close cannot both pass using stale selection', async () => {
    const { pvId, turno, oferta } = await offerFixture();
    await prisma.arqueoCaja.create({ data: { tenantId, turnoId: turno.id, puntoDeVentaId: pvId, totalEfectivoCup: 10000 } });
    let invoicing!: Promise<boolean>, closing!: Promise<boolean>;
    let closeDone = false;
    await prisma.$transaction(async tx => {
      await lockOferta(tx, tenantId, oferta.id);
      invoicing = facturarOfertaAction({ ofertaId: oferta.id, puntoDeVentaId: pvId, tipoVencimiento: 'plazo' })
        .then(r => r.success);
      await waitFor(async () => (await blocked('%pg_advisory_xact_lock%')) >= 1);
      closing = cerrarTurnoAction({ turnoId: turno.id }).then(r => { closeDone = true; return r.success; });
      await waitFor(async () => closeDone || (await blocked('%turnos_punto_venta%')) >= 1);
    }, { timeout: 15000 });
    const [invoiceOk, closeOk] = await Promise.all([invoicing, closing]);
    // A valid offer with sufficient FIFO can be invoiced, but cannot enter the closed shift.
    expect(Number(invoiceOk) + Number(closeOk)).toBe(1);
    const finalShift = await prisma.turnoPuntoVenta.findUniqueOrThrow({ where: { id: turno.id } });
    if (finalShift.estado === 'CERRADO') expect(await prisma.venta.count({ where: { tenantId, ofertaId: oferta.id } })).toBe(0);
    else expect(await prisma.venta.count({ where: { tenantId, ofertaId: oferta.id } })).toBe(1);
  }, 20000);

  it.each(['web', 'mobile', 'auto'] as const)('61 %s cannot open a shift with foreign employee', async method => {
    const foreign = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
    const employee = await prisma.empleado.create({ data: { tenantId: foreign.tenantId, nombre: 'Foreign', apellido: 'Fixture',
      cargo: 'QA', salarioBases: 0, fechaContratacion: new Date() } });
    const { pvId } = await pointWithStock();
    if (method === 'auto') await prisma.puntoDeVenta.update({ where: { pvId }, data: { tipoCaja: 'SECUNDARIA' } });
    const input = { puntoDeVentaId: pvId, empleadoId: employee.empleadoId, fondoInicialCup: 0, fondoInicialUsd: 0 };
    if (method === 'mobile') {
      const res = await openMobile(new Request('http://localhost/api/mobile/pos/turnos', {
        method: 'POST', body: JSON.stringify(input),
      }));
      expect(res.status).toBe(404);
    } else {
      const res = await (method === 'auto' ? getOrCreateTurnoActivo(input) : abrirTurnoAction(input));
      expect(res).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    }
    expect(await prisma.turnoPuntoVenta.count({ where: { tenantId, puntoDeVentaId: pvId } })).toBe(0);
  });

  it('61 local employee and null remain accepted', async () => {
    const employee = await prisma.empleado.create({ data: { tenantId, nombre: 'Own', apellido: 'Fixture',
      cargo: 'QA', salarioBases: 0, fechaContratacion: new Date() } });
    const a = await pointWithStock(), b = await pointWithStock();
    expect(await abrirTurnoAction({ puntoDeVentaId: a.pvId, empleadoId: employee.empleadoId, fondoInicialCup: 0, fondoInicialUsd: 0 })).toMatchObject({ success: true });
    expect(await abrirTurnoAction({ puntoDeVentaId: b.pvId, fondoInicialCup: 0, fondoInicialUsd: 0 })).toMatchObject({ success: true });
  });
});
