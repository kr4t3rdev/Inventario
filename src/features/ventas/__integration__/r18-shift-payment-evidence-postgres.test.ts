import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import { withTestTenant } from '@/lib/db/tenant-context';
import { facturarOfertaWorkflow } from '@/features/ofertas/services/facturar-oferta-workflow';
import { getShiftExpected } from '@/features/turnos-pos/shift-expected';
import { closeShift } from '@/features/turnos-pos/shift-close-service';
import { AccountingAccountsService } from '@/features/contabilidad/services/accounting-accounts-service';
assertDisposableDatabase(process.env);
let tenantId = '', userId = '', categoriaId = '', almacenId = '', vendorId = '';
const inTenant = <T>(action: () => Promise<T>) => withTestTenant(tenantId, action);
beforeEach(async () => {
  const prefix = 'r18-shift-evidence-' + randomUUID();
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId;
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'fixture' } })).userId;
  categoriaId = (await prisma.categoria.create({ data: { tenantId, nombre: prefix } })).catId;
  almacenId = (await prisma.almacen.create({ data: { tenantId, nombre: prefix } })).almacenId;
  vendorId = (await prisma.vendor.create({ data: { tenantId, nombre: prefix } })).vendorId;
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

async function offerFixture() {
  const { pvId, productoId } = await pointWithStock();
  const turno = await shift(pvId);
  const clienteId = (await prisma.cliente.create({ data: { tenantId, nombre: randomUUID() } })).clienteId;
  const items = [{ productoId, cantidad: 1, precioUnitario: 500, total: 500 }];
  const oferta = await prisma.oferta.create({ data: { tenantId, clienteId, numeroOferta: randomUUID(),
    estado: 'ACEPTADA', subtotal: 500, total: 500, items: { create: items } } });
  return { turno, pvId, params: { tenantId, ofertaId: oferta.id, clienteId, puntoDeVentaId: pvId, turnoId: turno.id, usuarioId: userId,
    subtotal: 500, impuestos: 0, total: 500, items } };
}
describe('R18 payment evidence', () => {
  it.each([['EFECTIVO','Efectivo','esperadoEfectivoCup'], ['CORRIENTE','Transferencia','esperadoTransferencia'], ['CORRIENTE','Tarjeta','esperadoTarjeta']] as const)
    ('66 paid offer %s %s records evidence and closes', async (tipoCuenta, nombre, medio) => {
      const { turno, pvId, params } = await offerFixture();
      const cuenta = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(),
        tipoCuenta, moneda: 'CUP' } });
      await prisma.tipoPago.create({ data: { tenantId, nombre, cuentaDefecto: cuenta.cuentaId } });
      const result = await inTenant(() => prisma.$transaction(tx => facturarOfertaWorkflow(tx, {
        ...params, tipoVencimiento: 'contra_pago', cuentaBancariaId: cuenta.cuentaId,
      })));
      const expected = await getShiftExpected(prisma, turno);
      expect(expected).toMatchObject({ [medio]: 500, evidenciaCompleta: true, totalVentaTurno: 500 });
      expect(await prisma.venta.findUnique({ where: { ventaId: result.ventaId } })).toMatchObject({ metodoPago: nombre.toUpperCase() });
      const cash = medio === 'esperadoEfectivoCup' ? 500 : 0;
      const card = medio === 'esperadoTarjeta' ? 500 : 0;
      const transfer = medio === 'esperadoTransferencia' ? 500 : 0;
      await prisma.arqueoCaja.create({ data: { tenantId, turnoId: turno.id, puntoDeVentaId: pvId,
        totalEfectivoCup: 10000 + cash, totalTarjeta: card, totalTransferencia: transfer,
        esperadoEfectivoCup: cash, esperadoTarjeta: card, esperadoTransferencia: transfer } });
      expect(await inTenant(() => closeShift(tenantId, turno.id))).toMatchObject({ estado: 'CERRADO' });
    });
  it('66 rejects unknown bank instrument instead of fabricating a payment medium', async () => {
    const { params } = await offerFixture();
    const cuenta = await prisma.cuentaBancaria.create({ data: { tenantId, nombreBanco: 'Fixture', numeroCuenta: randomUUID(),
      tipoCuenta: 'CORRIENTE', moneda: 'CUP' } });
    await prisma.tipoPago.create({ data: { tenantId, nombre: 'Genérico', cuentaDefecto: cuenta.cuentaId } });
    await expect(inTenant(() => prisma.$transaction(tx => facturarOfertaWorkflow(tx, {
      ...params, tipoVencimiento: 'contra_pago', cuentaBancariaId: cuenta.cuentaId,
    })))).rejects.toMatchObject({ code: 'CONFIGURACION_COBRO_INVALIDA' });
    expect(await prisma.venta.count({ where: { tenantId, ofertaId: params.ofertaId } })).toBe(0);
  });
  it('70 closed shift retains originally evidenced implicit credit after CxC annulment', async () => {
    const { turno, pvId, params } = await offerFixture();
    const result = await inTenant(() => prisma.$transaction(tx => facturarOfertaWorkflow(tx, { ...params, tipoVencimiento: 'plazo' })));
    // Represent a legacy sale with immutable original credit evidenced by its linked debt, no explicit medium.
    await prisma.venta.update({ where: { ventaId: result.ventaId }, data: { metodoPago: null, montoCredito: null } });
    await prisma.arqueoCaja.create({ data: { tenantId, turnoId: turno.id, puntoDeVentaId: pvId, totalEfectivoCup: 10000,
      totalCredito: 500, esperadoCredito: 500 } });
    const closed = await inTenant(() => closeShift(tenantId, turno.id));
    const cxc = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { facturaId: result.facturaId } });
    await AccountingAccountsService.annulReceivable({ id: cxc.id, tenantId });
    expect(await getShiftExpected(prisma, closed)).toMatchObject({ esperadoCredito: 500, evidenciaCompleta: true, totalVentaTurno: 500 });
  });
});
