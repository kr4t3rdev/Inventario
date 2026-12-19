import { settleInitialPayableAction, settleInitialReceivableAction } from
  '@/features/contabilidad/actions-subledger-settlement';
import { seedPlantillasGlobales } from
  '@/features/contabilidad-formal/services/seed-plan-contable';
import { recolectarCandidatos } from '@/features/contabilidad-formal/services/replay-source-collector';
import { Prisma } from '@/generated/prisma/client';
import { writeFileSync } from 'node:fs';
import { insertarAsientoConNumeracion } from
  '@/features/contabilidad-formal/services/posting-engine';
import { abrirPeriodoAction, cerrarPeriodoAction } from '@/features/contabilidad/actions-periodos';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  assertDisposableDatabase,
  assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';
import { prisma } from '@/lib/prisma';
import {
  captureFinancialAuxiliaryCheckpoint,
  collectFinancialAuxiliaryEvidence,
} from '../services/financial-auxiliary-checkpoint-service';
import { readFinancialControlBalancesAtCutoffInTransaction } from
  '../services/financial-control-balances-at-cutoff';

function toPostingLine(line: {
  orden: number; cuentaId: string; debe?: number; haber?: number;
  monedaOriginal: string; montoOriginal: number; referencia?: string;
}) {
  return {
    ...line,
    debe: new Prisma.Decimal(line.debe ?? 0),
    haber: new Prisma.Decimal(line.haber ?? 0),
    montoOriginal: new Prisma.Decimal(line.montoOriginal),
    tasaCambio: null,
    fxEvidenceFingerprint: null,
    referencia: line.referencia ?? null,
  };
}

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

afterAll(async () => prisma.$disconnect());
afterAll(() => vi.unstubAllEnvs());

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{
    databaseName: string; roleName: string; serverPort: number;
  }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName",
      inet_server_port() AS "serverPort"
  `;
  assertDisposableDatabaseIdentity(identity, process.env);
});

it.each([10, -10])('cierra y abre idempotentemente con resultado de %i CUP', async (resultAmount) => {
  const clockFile = process.env.TCP_TEST_POSTGRES_CLOCK_FILE;
  if (clockFile) writeFileSync(clockFile, '-604800');
  const isLoss = resultAmount < 0;
  const capitalAmount = 380 - resultAmount;
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const tenant = await prisma.tenant.create({ data: { nombre: `checkpoint-${suffix}` } });
  await prisma.moneda.upsert({
    where: { codigo: 'CUP' }, create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: '$' },
    update: {},
  });
  await prisma.tenantAccountingPolicy.create({
    data: { tenantId: tenant.tenantId, functionalCurrencyCode: 'CUP', updatedBy: 'QA' },
  });
  const ledger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '102', nombre: 'Banco',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const cashLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '101', nombre: 'Caja',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const contra = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '301', nombre: 'Capital',
      tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  });
  const inventoryLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '103', nombre: 'Inventario',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const expenseLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '501', nombre: 'Costo de venta',
      tipo: 'GASTO', naturaleza: 'DEUDORA' },
  });
  const receivableLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '121', nombre: 'CxC clientes',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const payableLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '211', nombre: 'CxP proveedores',
      tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  });
  const debtLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '221', nombre: 'Deuda externa',
      tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  });
  const capitalLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '302', nombre: 'Capital social',
      tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  });
  const customerAdvanceLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '213', nombre: 'Anticipos de clientes',
      tipo: 'PASIVO', naturaleza: 'ACREEDORA' },
  });
  const loanLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '123', nombre: 'Préstamos otorgados',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const supplierAdvanceLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '124', nombre: 'Anticipos a proveedores',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  const retainedLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '303', nombre: 'Resultados acumulados',
      tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  });
  const currentResultLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '304', nombre: 'Resultado del período',
      tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' },
  });
  const incomeLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '401', nombre: 'Ingreso QA',
      tipo: 'INGRESO', naturaleza: 'ACREEDORA' },
  });
  await prisma.cuentaRolTenant.create({
    data: { tenantId: tenant.tenantId, cuentaId: inventoryLedger.cuentaContableId,
      rol: 'INVENTARIOS' },
  });
  await prisma.cuentaRolTenant.createMany({ data: [
    { tenantId: tenant.tenantId, cuentaId: cashLedger.cuentaContableId,
      rol: 'CAJA_PRINCIPAL' },
    { tenantId: tenant.tenantId, cuentaId: receivableLedger.cuentaContableId,
      rol: 'CXC_CLIENTES' },
    { tenantId: tenant.tenantId, cuentaId: payableLedger.cuentaContableId,
      rol: 'CXP_PROVEEDORES' },
    { tenantId: tenant.tenantId, cuentaId: debtLedger.cuentaContableId,
      rol: 'DEUDAS_RECIBIDAS' },
    { tenantId: tenant.tenantId, cuentaId: capitalLedger.cuentaContableId,
      rol: 'CAPITAL_SOCIAL' },
    { tenantId: tenant.tenantId, cuentaId: customerAdvanceLedger.cuentaContableId,
      rol: 'ANTICIPOS_CLIENTES' },
    { tenantId: tenant.tenantId, cuentaId: loanLedger.cuentaContableId,
      rol: 'PRESTAMOS_OTORGADOS' },
    { tenantId: tenant.tenantId, cuentaId: supplierAdvanceLedger.cuentaContableId,
      rol: 'ANTICIPOS_PROVEEDORES' },
    { tenantId: tenant.tenantId, cuentaId: retainedLedger.cuentaContableId,
      rol: 'RESULTADOS_ACUMULADOS' },
    { tenantId: tenant.tenantId, cuentaId: currentResultLedger.cuentaContableId,
      rol: 'RESULTADO_PERIODO' },
  ] });
  const [bankCreation] = await prisma.$queryRaw<Array<{ fecha: Date }>>`
    SELECT statement_timestamp() AS fecha
  `;
  const account = await prisma.cuentaBancaria.create({
    data: { tenantId: tenant.tenantId, nombreBanco: 'QA', numeroCuenta: suffix.slice(0, 16),
      tipoCuenta: 'corriente', moneda: 'CUP', saldo: 100,
      cuentaContableInicialId: ledger.cuentaContableId, createdAt: bankCreation.fecha },
  });
  const anchor = await prisma.auditoriaEscrituraBancaria.findFirstOrThrow({
    where: { tenantId: tenant.tenantId, cuentaId: account.cuentaId, operacion: 'INSERT' },
  });
  const openedAt = new Date(anchor.registradaAt.getTime() - 1);
  const period = await prisma.periodoContable.create({
    data: { tenantId: tenant.tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: openedAt,
      fechaFin: new Date(Date.now() + 86_400_000) },
  });
  const journal = await prisma.diario.create({
    data: { tenantId: tenant.tenantId, codigo: suffix.slice(0, 8), nombre: 'QA',
      tipo: 'APERTURA_CIERRE' },
  });
  const { catId } = await prisma.categoria.create({
    data: { tenantId: tenant.tenantId, nombre: `QA-${suffix}` },
  });
  const { almacenId } = await prisma.almacen.create({
    data: { tenantId: tenant.tenantId, nombre: `QA-${suffix}` },
  });
  const { id: productoId } = await prisma.producto.create({
    data: { tenantId: tenant.tenantId, nombre: `QA-${suffix}`, precioCosto: 25,
      precioVenta: 50, stock: 10, categoriaId: catId, almacenId },
  });
  const location = { productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId };
  const inventoryOpeningAt = new Date(openedAt.getTime() + 1);
  const stock = await prisma.$transaction(async (tx) => {
    const created = await tx.stockUbicacion.create({
      data: { ...location, tenantId: tenant.tenantId, cantidad: 10, cantidadDisponible: 10 },
    });
    await tx.stockMoveLine.create({
      data: { tenantId: tenant.tenantId, productoTenantId: tenant.tenantId, productoId,
        tipoOrigen: 'INVENTARIO_INICIAL', origenId: `qa-opening-${suffix}`, ...location,
        cantidad: 10, costoUnitario: 25, costoTotal: 250, createdAt: inventoryOpeningAt },
    });
    return created;
  });
  const initialization = await prisma.inicializacionContable.create({
    data: { tenantId: tenant.tenantId, idempotencyKey: suffix, payloadHash: suffix.repeat(2) },
  });
  const customer = await prisma.cliente.create({
    data: { tenantId: tenant.tenantId, nombre: 'Cliente externo QA' },
  });
  const receivable = await prisma.cuentaPorCobrar.create({
    data: {
      tenantId: tenant.tenantId, inicializacionId: initialization.inicializacionId,
      clienteId: customer.clienteId, referenciaInicial: 'AR-QA', tipoCuenta: 'APERTURA_EXTERNA',
      monedaOriginal: 'CUP', monedaFuncional: 'CUP', montoDeuda: 200, montoDeudaFuncional: 200, montoPagadoFuncional: 0,
    },
  });
  const vendor = await prisma.vendor.create({
    data: { tenantId: tenant.tenantId, nombre: 'Proveedor externo QA' },
  });
  const payable = await prisma.cuentaPorPagar.create({
    data: {
      tenantId: tenant.tenantId, inicializacionId: initialization.inicializacionId,
      referenciaInicial: 'AP-QA', tipo: 'inicial_externa', saldoPendiente: 100,
      proveedorId: vendor.vendorId, fechaEmision: null,
      monedaOriginal: 'CUP', monedaFuncional: 'CUP', montoDeuda: 100, montoDeudaFuncional: 100, montoPagadoFuncional: 0,
    },
  });
  await prisma.$transaction((tx) => insertarAsientoConNumeracion(
    tx, { tenantId: tenant.tenantId, userId: 'QA' }, {
      diarioId: journal.diarioId, periodoId: period.periodoId, fecha: openedAt,
      origenTipo: 'inicializacion_contable', origenId: suffix,
      descripcion: 'Partidas externas QA', createdBy: 'QA',
      lineas: [
        { cuentaId: receivableLedger.cuentaContableId, orden: 1, debe: 200,
          monedaOriginal: 'CUP', montoOriginal: 200, referencia: 'Apertura AR-QA' },
        { cuentaId: payableLedger.cuentaContableId, orden: 2, haber: 100,
          monedaOriginal: 'CUP', montoOriginal: 100, referencia: 'Apertura AP-QA' },
        { cuentaId: retainedLedger.cuentaContableId, orden: 3, haber: 100,
          monedaOriginal: 'CUP', montoOriginal: 100 },
      ].map(toPostingLine),
    },
  ));
  await prisma.$transaction((tx) => insertarAsientoConNumeracion(tx, { tenantId: tenant.tenantId, userId: 'QA' }, { diarioId: journal.diarioId,
      periodoId: period.periodoId, origenTipo: 'qa-apertura',
      origenId: account.cuentaId, fecha: openedAt, descripcion: 'Apertura QA',
      createdBy: 'QA', lineas: [
        { cuentaId: ledger.cuentaContableId, orden: 1, debe: 100,
          monedaOriginal: 'CUP', montoOriginal: 100 },
        { cuentaId: inventoryLedger.cuentaContableId, orden: 2, debe: 250,
          monedaOriginal: 'CUP', montoOriginal: 250 },
        { cuentaId: debtLedger.cuentaContableId, orden: 5, haber: 80,
          monedaOriginal: 'CUP', montoOriginal: 80 },
        { cuentaId: capitalLedger.cuentaContableId, orden: 6, haber: capitalAmount,
          monedaOriginal: 'CUP', montoOriginal: capitalAmount },
        { cuentaId: customerAdvanceLedger.cuentaContableId, orden: 7, haber: 15,
          monedaOriginal: 'CUP', montoOriginal: 15 },
        { cuentaId: loanLedger.cuentaContableId, orden: 8, debe: 30,
          monedaOriginal: 'CUP', montoOriginal: 30 },
        { cuentaId: supplierAdvanceLedger.cuentaContableId, orden: 9, debe: 20,
          monedaOriginal: 'CUP', montoOriginal: 20 },
        { cuentaId: retainedLedger.cuentaContableId, orden: 10, debe: 75,
          monedaOriginal: 'CUP', montoOriginal: 75 },
        { cuentaId: isLoss ? expenseLedger.cuentaContableId : incomeLedger.cuentaContableId,
          orden: 11, debe: isLoss ? 10 : 0, haber: isLoss ? 0 : 10,
          monedaOriginal: 'CUP', montoOriginal: 10 },
      ].map(toPostingLine),
    }));
  const [current] = await prisma.$queryRaw<Array<{ cutoff: Date }>>`
    SELECT statement_timestamp() AS "cutoff"
  `;
  const boundary = clockFile ? { cutoff: new Date('2026-12-01T00:00:00.000Z') } : current;
  if (clockFile) {
    expect(current.cutoff.getTime()).toBeLessThan(boundary.cutoff.getTime());
    writeFileSync(clockFile, '0');
  }
  await prisma.periodoContable.update({
    where: { periodoId: period.periodoId },
    data: { fechaFin: new Date(boundary.cutoff.getTime() - 1) },
  });
  const postingPeriod = await prisma.periodoContable.create({
    data: {
      tenantId: tenant.tenantId,
      tipo: 'DIARIO',
      fechaInicio: boundary.cutoff,
      estado: 'ABIERTO',
      fechaFin: new Date(boundary.cutoff.getTime() + 86_400_000 - 1),
    },
  });
  const lateBankLedger = await prisma.cuentaContable.create({
    data: { tenantId: tenant.tenantId, codigo: '104', nombre: 'Banco posterior',
      tipo: 'ACTIVO', naturaleza: 'DEUDORA' },
  });
  await prisma.cuentaBancaria.create({
    data: { tenantId: tenant.tenantId, nombreBanco: 'QA posterior',
      numeroCuenta: `late-${suffix.slice(0, 10)}`, tipoCuenta: 'corriente',
      moneda: 'CUP', saldo: 900, cuentaContableInicialId: lateBankLedger.cuentaContableId,
      createdAt: boundary.cutoff },
  });
  await prisma.$transaction(async (tx) => {
    await tx.cuentaBancaria.update({
      where: { cuentaId: account.cuentaId }, data: { saldo: { increment: 30 } },
    });
    const adjustment = await tx.ajusteBancario.create({
      data: { tenantId: tenant.tenantId, cuentaId: account.cuentaId, tipo: 'ingreso',
        monto: 30, moneda: 'CUP', fechaOperacion: new Date(), motivo: 'QA',
        descripcion: 'Movimiento posterior al corte', realizadoPor: 'QA' },
    });
    await insertarAsientoConNumeracion(tx, { tenantId: tenant.tenantId, userId: 'QA' }, { diarioId: journal.diarioId,
        periodoId: postingPeriod.periodoId, origenTipo: 'ajuste_bancario',
        origenId: adjustment.ajusteId, fecha: adjustment.fechaOperacion,
        descripcion: adjustment.descripcion, createdBy: 'QA', hash: `${suffix}-movement`,
        lineas: [
          { cuentaId: ledger.cuentaContableId, orden: 1, debe: 30,
            monedaOriginal: 'CUP', montoOriginal: 30 },
          { cuentaId: contra.cuentaContableId, orden: 2, haber: 30,
            monedaOriginal: 'CUP', montoOriginal: 30 },
        ].map(toPostingLine),
    });
    const postCutoffAt = boundary.cutoff;
    await tx.stockUbicacion.update({ where: { id: stock.id }, data: { cantidad: 7 } });
    await tx.stockMoveLine.create({
      data: { tenantId: tenant.tenantId, productoTenantId: tenant.tenantId, productoId,
        tipoOrigen: 'VENTA', origenId: `qa-sale-${suffix}`, ...location,
        cantidad: -3, costoUnitario: 25, costoTotal: -75, createdAt: postCutoffAt },
    });
    await insertarAsientoConNumeracion(tx, { tenantId: tenant.tenantId, userId: 'QA' }, { diarioId: journal.diarioId,
        periodoId: postingPeriod.periodoId, origenTipo: 'venta_costo',
        origenId: `qa-sale-${suffix}`, fecha: postCutoffAt,
        descripcion: 'Costo posterior al corte', createdBy: 'QA', hash: `${suffix}-cost`,
        lineas: [
          { cuentaId: inventoryLedger.cuentaContableId, orden: 1, haber: 75,
            monedaOriginal: 'CUP', montoOriginal: 75 },
          { cuentaId: expenseLedger.cuentaContableId, orden: 2, debe: 75,
            monedaOriginal: 'CUP', montoOriginal: 75 },
        ].map(toPostingLine),
    });
    if (clockFile) return;
    await tx.cuentaBancaria.update({
      where: { cuentaId: account.cuentaId }, data: { saldo: { increment: 5 } },
    });
    const settlement = await tx.ajusteBancario.create({
      data: { tenantId: tenant.tenantId, cuentaId: account.cuentaId, tipo: 'ingreso',
        monto: 5, moneda: 'CUP', fechaOperacion: postCutoffAt, motivo: 'QA',
        descripcion: 'Liquidación posterior de CxC y CxP', realizadoPor: 'QA' },
    });
    await insertarAsientoConNumeracion(tx, { tenantId: tenant.tenantId, userId: 'QA' }, { diarioId: journal.diarioId,
        periodoId: postingPeriod.periodoId, origenTipo: 'ajuste_bancario',
        origenId: settlement.ajusteId, fecha: postCutoffAt,
        descripcion: settlement.descripcion, createdBy: 'QA', hash: `${suffix}-settlement`,
        lineas: [
          { cuentaId: ledger.cuentaContableId, orden: 1, debe: 5,
            monedaOriginal: 'CUP', montoOriginal: 5 },
          { cuentaId: payableLedger.cuentaContableId, orden: 2, debe: 20,
            monedaOriginal: 'CUP', montoOriginal: 20 },
          { cuentaId: receivableLedger.cuentaContableId, orden: 3, haber: 25,
            monedaOriginal: 'CUP', montoOriginal: 25 },
        ].map(toPostingLine),
    });
  });

  const actor = await prisma.user.create({
    data: { name: 'QA cierre', email: `cutoff-${suffix}@test.local`, password: 'fixture' },
  });
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: actor.userId, name: actor.name, email: actor.email, role: 'admin',
    isActive: true, tenantId: tenant.tenantId, tenantRole: 'manager',
    planFeatures: { contabilidad: true, "cuentas-cobrar": true, "cuentas-pagar": true },
  });
  vi.stubEnv('CONTABILIDAD_FORMAL_MODE', 'enforce');
  if (clockFile) {
    vi.stubEnv('CONTABILIDAD_FORMAL_NO_CASH_MODE', 'enforce');
    await seedPlantillasGlobales(prisma);
    await prisma.diario.createMany({
      data: (['VENTAS', 'COMPRAS'] as const).map((tipo) => ({
        tenantId: tenant.tenantId, tipo, codigo: tipo, nombre: tipo,
      })),
    });
    await prisma.tenantLicense.create({
      data: {
        tenantId: tenant.tenantId, activa: true,
        expiracion: new Date(Date.now() + 86_400_000),
        features: { 'contabilidad-formal': true },
      },
    });
    const paymentType = await prisma.tipoPago.create({
      data: { tenantId: tenant.tenantId, nombre: 'Transferencia QA', requiereCuenta: false },
    });
    const common = { cuentaId: account.cuentaId, fechaEfectiva: '2026-12-01' };
    const receipt = await settleInitialReceivableAction({
      ...common, cuentaPorCobrarId: receivable.id, tipoPagoId: paymentType.tipoId,
      monto: '25', referencia: 'cobro-diciembre',
    });
    expect(receipt, JSON.stringify(receipt)).toMatchObject({
      success: true, data: { posteoFormal: { estado: 'CONTABILIZADO' } },
    });
    const payment = await settleInitialPayableAction({
      ...common, cuentaPorPagarId: payable.cuentaPorPagarId,
      monto: '20', referencia: 'pago-diciembre',
    });
    expect(payment, JSON.stringify(payment)).toMatchObject({
      success: true, data: { posteoFormal: { estado: 'CONTABILIZADO' } },
    });
    const replay = await recolectarCandidatos(tenant.tenantId);
    for (const origin of ['cobro_cxc_externo', 'pago_cxp_externo']) {
      const candidate = replay.find(({ origenTipo }) => origenTipo === origin);
      expect(candidate?.causaOmision).toBeUndefined();
      expect(candidate?.evento).toMatchObject({ cuentaBancariaId: account.cuentaId });
    }
  }
  await prisma.cuentaBancaria.update({
    where: { cuentaId: account.cuentaId }, data: { isActive: false },
  });

  const evidence = await prisma.$transaction((tx) => collectFinancialAuxiliaryEvidence({
    client: tx, tenantId: tenant.tenantId, cutoffAt: boundary.cutoff,
    functionalCurrency: 'CUP',
  }));
  expect(evidence.bankAccounts).toHaveLength(2);
  expect(evidence.bankAccounts[0].originalAmount).toBe('100');
  expect(evidence.bankAccounts[1]).toMatchObject({
    sourceId: cashLedger.cuentaContableId,
    sourceType: 'CAJA_PRINCIPAL_CONTROL_TOTAL',
    originalAmount: '0',
  });
  expect(evidence.receivables[0].originalAmount).toBe('200');
  expect(evidence.payables[0].originalAmount).toBe('100');
  expect(evidence.inventory).toHaveLength(1);
  expect(evidence.inventory[0]).toMatchObject({
    sourceId: inventoryLedger.cuentaContableId,
    originalAmount: '250',
    identity: {
      quantities: [{ productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, cantidad: 10 }],
    },
  });
  expect(await prisma.financialAuxiliaryCheckpoint.findUnique({
    where: { tenantId_cutoffAt: { tenantId: tenant.tenantId, cutoffAt: boundary.cutoff } },
  })).toBeNull();
  const result = await cerrarPeriodoAction({ periodoId: period.periodoId });
  if (!result.success) throw new Error(result.error.message);
  const closed = await prisma.periodoContable.findUniqueOrThrow({
    where: { periodoId: period.periodoId },
  });
  expect(closed.estado).toBe('APROBADO');
  const entry = await prisma.asiento.findFirstOrThrow({
    where: { tenantId: tenant.tenantId, origenTipo: 'cierre_periodo', origenId: period.periodoId },
    include: { lineas: true },
  });
  expect(entry.fecha).toEqual(closed.fechaFin);
  expect(entry.lineas).toHaveLength(2);
  const nominalAccount = isLoss ? expenseLedger : incomeLedger;
  const nominalLine = entry.lineas.find((line) => line.cuentaId === nominalAccount.cuentaContableId);
  const resultLine = entry.lineas.find((line) =>
    line.cuentaId === currentResultLedger.cuentaContableId,
  );
  expect(nominalLine?.[isLoss ? 'haber' : 'debe'].toString()).toBe('10');
  expect(resultLine?.[isLoss ? 'debe' : 'haber'].toString()).toBe('10');

  const openingInput = {
    tipo: 'MENSUAL' as const,
    fechaInicio: boundary.cutoff.toISOString(),
    fechaFin: new Date(boundary.cutoff.getTime() + 30 * 86_400_000).toISOString(),
  };
  const [opened, actionRetry] = await Promise.all([
    abrirPeriodoAction(openingInput),
    abrirPeriodoAction(openingInput),
  ]);
  if (!opened.success) throw new Error(opened.error.message);
  const nextPeriod = opened.data.periodo;
  expect(closed.fechaFin.getTime() + 1).toBe(new Date(nextPeriod.fechaInicio).getTime());
  const opening = await prisma.aperturaPeriodo.findUniqueOrThrow({
    where: { periodoId: nextPeriod.periodoId },
  });
  expect(actionRetry).toMatchObject({
    success: true,
    data: { periodo: { periodoId: nextPeriod.periodoId } },
  });
  const conflict = await abrirPeriodoAction({ ...openingInput, modoContable: 'DEVENGO' });
  expect(conflict).toMatchObject({
    success: false,
    error: { code: 'PERIODO_SOLAPADO' },
  });
  expect(await prisma.auditLog.count({
    where: {
      entidad: 'CIERRE_CONTABLE', entidadId: nextPeriod.periodoId, accion: 'CREATE',
      detalles: { path: ['accion'], equals: 'ABRIR' },
    },
  })).toBe(1);
  expect([
    opening.saldoCajaInicial?.toString(),
    opening.saldoBancoInicial?.toString(),
    opening.saldoInventarioInicial?.toString(),
    opening.saldoCuentasCobrarInicial?.toString(),
    opening.saldoCuentasPagarInicial?.toString(),
    opening.saldoCapitalInicial?.toString(),
    opening.saldoResultadoAcumInicial?.toString(),
  ]).toEqual(['0', '100', '250', '200', '100', String(capitalAmount), String(25 + resultAmount)]);
  expect(opening.detalleJson).toMatchObject({
    origen: 'RECONSTRUCCION_AUDITADA',
    cutoffAt: boundary.cutoff.toISOString(),
    totales: { difference: '0' },
    evidencia: {
      receivables: expect.arrayContaining([expect.objectContaining({
        identity: expect.objectContaining({
          partidasExternas: [expect.objectContaining({ cuentaId: receivable.id, funcional: '200.0000' })],
        }),
      })]),
      payables: expect.arrayContaining([expect.objectContaining({
        identity: expect.objectContaining({
          partidasExternas: [expect.objectContaining({
            cuentaId: payable.cuentaPorPagarId, funcional: '100.0000',
          })],
        }),
      })]),
    },
  });
  const inventoryAnchor = await prisma.capturaInicialAuditoriaInventario.findUniqueOrThrow({
    where: { id: 'stock-ubicacion' },
  });
  const unsupportedStart = new Date(inventoryAnchor.registradaAt.getTime() - 2);
  const unsupported = await abrirPeriodoAction({
    tipo: 'DIARIO',
    fechaInicio: unsupportedStart.toISOString(),
    fechaFin: new Date(unsupportedStart.getTime() + 1).toISOString(),
  });
  expect(unsupported).toMatchObject({
    success: false,
    error: { code: 'APERTURA_SALDOS_NO_VERIFICABLES' },
  });
  expect(await prisma.periodoContable.count({
    where: { tenantId: tenant.tenantId, tipo: 'DIARIO', fechaInicio: unsupportedStart },
  })).toBe(0);
  expect(await prisma.financialAuxiliaryCheckpoint.findUnique({
    where: { tenantId_cutoffAt: { tenantId: tenant.tenantId, cutoffAt: boundary.cutoff } },
  })).toBeNull();
  const checkpoint = await prisma.$transaction((tx) =>
    captureFinancialAuxiliaryCheckpoint({
      tenantId: tenant.tenantId,
      capturedBy: 'QA',
      schemaVersion: 3,
      requestedCutoffAt: boundary.cutoff,
      client: tx,
      collectEvidence: async (client, cutoffAt) => {
        const auxiliaries = await collectFinancialAuxiliaryEvidence({
          client,
          tenantId: tenant.tenantId,
          cutoffAt,
          functionalCurrency: 'CUP',
        });
        return {
          functionalCurrency: 'CUP',
          balance: { functionalCurrency: 'CUP', cutoffAt: cutoffAt.toISOString() },
          result: { functionalCurrency: 'CUP', reconciledResult: '0' },
          resultThrough: cutoffAt.toISOString(),
          sourceFingerprints: { fixture: suffix },
          appliedFxEvidence: [],
          auxiliaries,
        };
      },
    }),
  );
  const checkpointPayload = checkpoint.payload as {
    version: number;
    cutoffAt: string;
    capturedAt: string;
    auxiliaries: {
      bankAccounts: Array<{ sourceType: string; originalAmount: string }>;
      inventory: Array<{ originalAmount: string }>;
      receivables: Array<{ originalAmount: string }>;
      payables: Array<{ originalAmount: string }>;
      debt: Array<{ originalAmount: string }>;
      capital: Array<{ originalAmount: string }>;
    };
  };
  expect(checkpointPayload).toMatchObject({
    version: 3,
    cutoffAt: boundary.cutoff.toISOString(),
    auxiliaries: {
      bankAccounts: [
        { sourceType: 'BANK_ACCOUNT', originalAmount: '100' },
        { sourceType: 'CAJA_PRINCIPAL_CONTROL_TOTAL', originalAmount: '0' },
      ],
      inventory: [{ originalAmount: '250' }],
      receivables: [
        { originalAmount: '200' },
        { originalAmount: '30' },
        { originalAmount: '20' },
      ],
      payables: [{ originalAmount: '100' }, { originalAmount: '15' }],
      debt: [{ originalAmount: '80' }],
      capital: [
        { originalAmount: String(capitalAmount) },
        { originalAmount: '25' },
        { originalAmount: String(resultAmount) },
      ],
    },
  });
  expect(new Date(checkpointPayload.capturedAt).getTime())
    .toBeGreaterThan(boundary.cutoff.getTime());
  const collectOnRetry = vi.fn();
  const retry = await prisma.$transaction((tx) =>
    captureFinancialAuxiliaryCheckpoint({
      tenantId: tenant.tenantId,
      capturedBy: 'QA',
      schemaVersion: 3,
      requestedCutoffAt: boundary.cutoff,
      client: tx,
      collectEvidence: collectOnRetry,
    }),
  );
  expect(retry.checkpointId).toBe(checkpoint.checkpointId);
  expect(collectOnRetry).not.toHaveBeenCalled();
  await expect(prisma.aperturaPeriodo.count({ where: { periodoId: nextPeriod.periodoId } }))
    .resolves.toBe(1);
  const [currentBoundary] = await prisma.$queryRaw<Array<{ cutoff: Date }>>`
    SELECT statement_timestamp() AS "cutoff"
  `;
  const currentControlBalances = await prisma.$transaction((tx) =>
    readFinancialControlBalancesAtCutoffInTransaction(tx, {
      tenantId: tenant.tenantId, cutoff: currentBoundary.cutoff,
    }),
  );
  expect(currentControlBalances).toEqual([
    { role: 'CAJA_PRINCIPAL', accountId: cashLedger.cuentaContableId, amount: '0' },
    { role: 'CXC_CLIENTES', accountId: receivableLedger.cuentaContableId, amount: '175' },
    { role: 'CXP_PROVEEDORES', accountId: payableLedger.cuentaContableId, amount: '80' },
    { role: 'DEUDAS_RECIBIDAS', accountId: debtLedger.cuentaContableId, amount: '80' },
    { role: 'CAPITAL_SOCIAL', accountId: capitalLedger.cuentaContableId, amount: String(capitalAmount) },
    { role: 'ANTICIPOS_CLIENTES', accountId: customerAdvanceLedger.cuentaContableId, amount: '15' },
    { role: 'PRESTAMOS_OTORGADOS', accountId: loanLedger.cuentaContableId, amount: '30' },
    { role: 'ANTICIPOS_PROVEEDORES', accountId: supplierAdvanceLedger.cuentaContableId, amount: '20' },
    { role: 'RESULTADOS_ACUMULADOS', accountId: retainedLedger.cuentaContableId, amount: '25' },
    { role: 'RESULTADO_PERIODO', accountId: currentResultLedger.cuentaContableId, amount: String(resultAmount) },
  ]);
  await expect(prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } }))
    .resolves.toMatchObject({ cantidad: 7 });
  await prisma.$transaction((tx) => insertarAsientoConNumeracion(
    tx, { tenantId: tenant.tenantId, userId: actor.userId }, {
      diarioId: journal.diarioId, periodoId: period.periodoId, fecha: closed.fechaFin,
      origenTipo: 'qa-cuentas-sin-cobertura', origenId: suffix,
      descripcion: 'Partidas compensadas sin evidencia auxiliar', createdBy: actor.userId,
      lineas: [
        { cuentaId: lateBankLedger.cuentaContableId, orden: 1, debe: 50,
          monedaOriginal: 'CUP', montoOriginal: 50 },
        { cuentaId: contra.cuentaContableId, orden: 2, haber: 50,
          monedaOriginal: 'CUP', montoOriginal: 50 },
      ].map(toPostingLine),
    },
  ));
  await expect(prisma.$transaction((client) => collectFinancialAuxiliaryEvidence({
    client, tenantId: tenant.tenantId, cutoffAt: boundary.cutoff, functionalCurrency: 'CUP',
  }))).rejects.toThrow('Hay cuentas del mayor con saldo al corte sin evidencia auxiliar');
});
