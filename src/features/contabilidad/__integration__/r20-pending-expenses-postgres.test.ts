import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { getGastosPendientesAction } from '../actions-reconciliacion';
import { buildAppliedFxEvidence } from '../domain/fx-evidence';
import { reconciliarGastoAdapter } from '../api/reconciliacion-gastos-adapter';
import { applyPagoGastoWorkflow } from '@/lib/services/pago-gastos-workflow';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/lib/auth-middleware', async original => ({ ...await original<typeof import('@/lib/auth-middleware')>(), authenticateUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/services/audit-log-service', () => ({ AuditLogService: { log: vi.fn(async () => null) } }));

const prefix = `r20-expense-${randomUUID()}`;
let userId = '', safe = false;
const ids: string[] = [];
const date = '2098-07-15T12:00:00.000Z';

async function fixture() {
  const name = prefix + ids.length;
  const { tenantId } = await prisma.tenant.create({ data: { nombre: name, slug: name } });
  ids.push(tenantId);
  return withTestTenant(tenantId, async () => {
    const { cuentaId } = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: name, numeroCuenta: name, tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 10000 } });
    const { tipoId } = await prisma.tipoPago.create({ data: { tenantId, nombre: name, requiereCuenta: false } });
    const { vendorId } = await prisma.vendor.create({ data: { tenantId, nombre: name } });
    const { catId } = await prisma.categoria.create({ data: { tenantId, nombre: name } });
    const { almacenId } = await prisma.almacen.create({ data: { tenantId, nombre: name } });
    const { id: productoId } = await prisma.producto.create({ data: { tenantId, nombre: name, precioCosto: 100, precioVenta: 150, stock: 1, categoriaId: catId, almacenId } });
    const { empleadoId } = await prisma.empleado.create({ data: { tenantId, nombre: name, apellido: 'QA', cargo: 'QA', salarioBases: 100, fechaContratacion: new Date(date) } });
    const { servicioId } = await prisma.servicios.create({ data: { tenantId, nombre: name, precio: 150, costo: 100, descripcion: 'QA' } });
    await prisma.periodoContable.create({ data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2098-07-01'), fechaFin: new Date('2098-07-31T23:59:59Z') } });
    const actor = { userId, name, email: prefix + '@test.local', role: 'admin' as const, isActive: true, tenantId, tenantRole: 'manager' as const, planFeatures: { contabilidad: true, servicios: true }, permissions: new Set(['financiero.contabilidad.acceder','financiero.conciliaciones.gestionar']) };
    const de = () => prisma.gastosDE.create({ data: { tenantId, proveedor: name, monto: 100, periodo: '2098-07' } });
    const compra = () => prisma.gastoCompra.create({ data: { tenantId, productoId, vendorId, cantidad: 1, precioUnitario: 100, total: 100 } });
    const salario = () => prisma.pagosalario.create({ data: { tenantId, empleadoId, salario: 100, periodo: '2098-07' } });
    const servicio = () => prisma.compraServicio.create({ data: { tenantId, servicioId, proveedorId: vendorId, costoUnitario: 100, cantidad: 1, total: 100, formaPago: 'EFECTIVO', estado: 'PENDIENTE', moneda: 'CUP' } });
    const ventaServicio = () => prisma.ventaServicios.create({ data: { tenantId, servicioId, cantidad: 1, costo: 100, total: 150, moneda: 'CUP' } });
    const pay = (tipoGasto: string, referenciaId: string, estado: string, monto: number, valid = true) =>
      prisma.reconciliacionGasto.create({ data: { tenantId, tipoGasto, referenciaId, cuentaId, tipoPagoId: tipoId, reconciliadoPor: userId, descripcion: 'QA', estado, monto, moneda: 'CUP',
        ...(tipoGasto === 'gastoDE' ? { gastosDEId: referenciaId } : tipoGasto === 'compra' ? { gastoCompraId: referenciaId } : tipoGasto === 'salario' ? { pgId: referenciaId } : {}),
        ...(valid ? { montoConvertido: monto, ...buildAppliedFxEvidence({ originalAmount: monto, originalCurrency: 'CUP', functionalCurrency: 'CUP', source: 'QA' }), rateEffectiveAt: null } : {}),
      } });
    const input = (referenciaId: string) => ({ tipoGasto: 'gastoDE' as const, referenciaId, gastosDEId: referenciaId, tenantId, reconciliadoPor: userId, cuentaId, tipoPagoId: tipoId, moneda: 'CUP', monto: 100, descripcion: 'QA', fechaReconciliacion: date, fechaPago: date });
    return { tenantId, actor, de, compra, salario, servicio, ventaServicio, pay, input, cuentaId, vendorId };
  });
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
  safe = true;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.local', password: 'synthetic-only' } })).userId;
});
afterAll(async () => {
  if (!safe) return;
  await prisma.reconciliacionGasto.deleteMany({ where: { tenantId: { in: ids } } });
  for (const tenantId of ids) {
    const where = { tenantId };
    await prisma.cuentaPorPagar.deleteMany({ where });
    await prisma.gastosDE.deleteMany({ where });
    await prisma.gastoCompra.deleteMany({ where });
    await prisma.pagosalario.deleteMany({ where });
    await prisma.compraServicio.deleteMany({ where });
    await prisma.ventaServicios.deleteMany({ where });
    await prisma.servicios.deleteMany({ where });
    await prisma.empleado.deleteMany({ where });
    await prisma.producto.deleteMany({ where });
    await prisma.almacen.deleteMany({ where });
    await prisma.categoria.deleteMany({ where });
    await prisma.vendor.deleteMany({ where });
    await prisma.tipoPago.deleteMany({ where });
    await prisma.cuentaBancaria.deleteMany({ where });
    await prisma.periodoCache.deleteMany({ where });
    await prisma.periodoContable.deleteMany({ where });
    await prisma.tenant.deleteMany({ where });
  }
  await prisma.user.deleteMany({ where: { userId } });
});

describe('R20 gastos pendientes #84–86', () => {
  it('84 saldo parcial funcional para los 5 tipos, paginación y filtro', async () => {
    const f = await fixture();
    await withTestTenant(f.tenantId, async () => {
      const refs = [{ tipo: 'gastoDE', id: (await f.de()).gastosDEId }, { tipo: 'compra', id: (await f.compra()).gastoCompraId },
        { tipo: 'salario', id: (await f.salario()).pgId }, { tipo: 'servicio', id: (await f.servicio()).compraServicioId }, { tipo: 'venta_servicio', id: (await f.ventaServicio()).ventaServicioId }];
      for (const ref of refs) await f.pay(ref.tipo, ref.id, 'PARCIAL', 40);
      vi.mocked(getCurrentUser).mockResolvedValue(f.actor);
      const web = await getGastosPendientesAction({ soloNoReconciliados: true, limit: 3 });
      expect(web).toMatchObject({ success: true, data: { pagination: { total: 5, totalPages: 2 } } });
    });
  });
  it('85 adapter permite primer pago real tras una fila no aplicada, no duplica pago posterior', async () => {
    const f = await fixture();
    await withTestTenant(f.tenantId, async () => {
      const { gastosDEId } = await f.de();
      await f.pay('gastoDE', gastosDEId, 'PENDIENTE', 100, false);
      await expect(reconciliarGastoAdapter(f.input(gastosDEId), f.actor)).resolves.toBeDefined();
      await expect(reconciliarGastoAdapter(f.input(gastosDEId), f.actor)).rejects.toMatchObject({ code: 'GASTO_YA_RECONCILIADO' });
      expect(await prisma.reconciliacionGasto.count({ where: { tenantId: f.tenantId, referenciaId: gastosDEId, estado: 'PAGADA' } })).toBe(1);
    });
  });
  it('86 writer directo no permite CxP viva aun sin consultar listado', async () => {
    const f = await fixture();
    await withTestTenant(f.tenantId, async () => {
      const { gastosDEId } = await f.de();
      await prisma.cuentaPorPagar.create({ data: { tenantId: f.tenantId, gastosDEId, montoDeuda: 100, saldoPendiente: 100, tipo: 'compra', numeroFactura: randomUUID() } });
      await expect(prisma.$transaction(tx => applyPagoGastoWorkflow(tx, f.input(gastosDEId)))).rejects.toMatchObject({ code: 'CXP_ACTIVA' });
    });
  });
});
