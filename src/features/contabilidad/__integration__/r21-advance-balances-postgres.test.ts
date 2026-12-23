import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  applyAnticipoAllocations, devolverFondosAnticipo,
  registrarMovimientoEfectivoAnticipo, reverseAnticipo,
} from '@/lib/services/anticipos-workflow';
import {
  seedPlanContable, seedPlantillasGlobales,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import {
  assertDisposableDatabase, assertDisposableDatabaseIdentity,
} from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

const suffix = randomUUID().replaceAll('-', '');
const fxCurrency = `R21A${suffix.slice(0, 10).toUpperCase()}`;
const previousFormalMode = process.env.CONTABILIDAD_FORMAL_MODE;
let tenantId = '', usuarioId = '', proveedorId = '', servicioId = '';
let cupAccount: { cuentaId: string; tipoPagoId: string };
let fxAccount: { cuentaId: string; tipoPagoId: string };

async function account(moneda: string) {
  const { cuentaId } = await prisma.cuentaBancaria.create({
    data: { tenantId, nombreBanco: 'R21 test', numeroCuenta: randomUUID(),
      tipoCuenta: 'EFECTIVO', moneda, saldo: 10000 },
  });
  const { tipoId: tipoPagoId } = await prisma.tipoPago.create({
    data: { tenantId, nombre: randomUUID(), requiereCuenta: true, cuentaDefecto: cuentaId },
  });
  return { cuentaId, tipoPagoId };
}

async function purchase(monto: number, moneda = 'CUP') {
  return (await prisma.compraServicio.create({
    data: { tenantId, servicioId, proveedorId, costoUnitario: monto, cantidad: 1,
      total: monto, formaPago: 'ANTICIPO_PAGO', estado: 'PENDIENTE', moneda },
  })).compraServicioId;
}

async function reserved(montoOriginal: number, moneda = 'CUP') {
  return (await prisma.anticipo.create({
    data: { tenantId, tipo: 'PAGO', proveedorId, montoOriginal,
      saldoDisponible: 0, moneda, createdById: usuarioId },
  })).anticipoId;
}

const fund = (anticipoId: string, monto: number, payment = cupAccount) =>
  prisma.$transaction(tx => registrarMovimientoEfectivoAnticipo(tx, {
    anticipoId, tenantId, usuarioId, monto, ...payment, idempotencyKey: randomUUID(),
  }));

const apply = (anticipoId: string, documentoDestinoId: string, montoAplicado: number) =>
  prisma.$transaction(tx => applyAnticipoAllocations(tx, [{ anticipoId, montoAplicado }], {
    tenantId, usuarioId, documentoDestinoId, contexto: 'COMPRA_SERVICIO',
  }));

const reverse = (anticipoId: string, documentoDestinoId: string, montoReverso: number, idempotencyKey = randomUUID()) =>
  prisma.$transaction(tx => reverseAnticipo(tx, {
    tenantId, usuarioId, anticipoId, documentoDestinoId, montoReverso, idempotencyKey,
  }), { timeout: 20_000 });

async function fullyApplied() {
  const anticipoId = await reserved(100);
  const document = await purchase(100);
  await fund(anticipoId, 100);
  await apply(anticipoId, document, 100);
  return { anticipoId, document };
}

const readAdvance = (anticipoId: string) =>
  prisma.anticipo.findUniqueOrThrow({ where: { anticipoId } });
const readMovement = (movimientoId: string) =>
  prisma.anticipoMovimiento.findUniqueOrThrow({ where: { movimientoId } });

describe('R21: conservación contable del anticipo en PostgreSQL aislado', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{
      databaseName: string; roleName: string; serverPort: number;
    }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    process.env.CONTABILIDAD_FORMAL_MODE = 'enforce';
    const name = `r21-advance-${suffix}`;
    tenantId = (await prisma.tenant.create({ data: { nombre: name, slug: name } })).tenantId;
    usuarioId = (await prisma.user.create({
      data: { name, email: `${name}@test.invalid`, password: 'fixture' },
    })).userId;
    proveedorId = (await prisma.vendor.create({ data: { tenantId, nombre: name } })).vendorId;
    servicioId = (await prisma.servicios.create({
      data: { tenantId, nombre: name, descripcion: 'R21 test', moneda: 'CUP', precio: 100 },
    })).servicioId;
    await prisma.moneda.upsert({
      where: { codigo: 'CUP' }, update: {},
      create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP' },
    });
    await prisma.moneda.create({
      data: { codigo: fxCurrency, nombre: 'R21 test currency', simbolo: fxCurrency },
    });
    await prisma.tenantAccountingPolicy.create({
      data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: usuarioId },
    });
    const now = new Date();
    await prisma.periodoContable.create({
      data: { tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
        fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
        fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)) },
    });
    await prisma.$transaction(tx => seedPlanContable(tx as never, tenantId));
    await seedPlantillasGlobales(prisma as never);
    await prisma.tenantLicense.create({
      data: { tenantId, activa: true, expiracion: new Date(Date.now() + 86_400_000),
        features: { 'contabilidad-formal': true } },
    });
    cupAccount = await account('CUP');
    fxAccount = await account(fxCurrency);
  });

  afterAll(() => {
    if (previousFormalMode === undefined) delete process.env.CONTABILIDAD_FORMAL_MODE;
    else process.env.CONTABILIDAD_FORMAL_MODE = previousFormalMode;
  });

  it('87: repetir una reversión parcial recupera exactamente el movimiento original', async () => {
    const { anticipoId, document } = await fullyApplied();
    const key = randomUUID();
    const first = await reverse(anticipoId, document, 20, key);
    const retry = await reverse(anticipoId, document, 20, key);
    expect(retry).toMatchObject({ movimientoId: first.movimientoId, saldoDisponible: 20, idempotentReplay: true });
    expect(Number((await readAdvance(anticipoId)).saldoDisponible)).toBe(20);
    expect(await prisma.anticipoMovimiento.count({ where: { anticipoId, tipoMovimiento: 'REVERSO' } })).toBe(1);
    expect(await prisma.asiento.count({
      where: { tenantId, origenTipo: 'anticipo_movimiento', origenId: first.movimientoId },
    })).toBe(1);
    await expect(reverse(anticipoId, document, 21, key)).rejects.toMatchObject({ code: 'IDEMPOTENCIA_CONFLICTO' });
  });

  it('87: dos solicitudes concurrentes equivalentes generan un reverso y un replay', async () => {
    const { anticipoId, document } = await fullyApplied();
    const key = randomUUID();
    const results = await Promise.all([
      reverse(anticipoId, document, 20, key), reverse(anticipoId, document, 20, key),
    ]);
    expect(results[0].movimientoId).toBe(results[1].movimientoId);
    expect(results.filter(x => x.idempotentReplay)).toHaveLength(1);
    expect(Number((await readAdvance(anticipoId)).saldoDisponible)).toBe(20);
    expect(await prisma.anticipoMovimiento.count({ where: { anticipoId, tipoMovimiento: 'REVERSO' } })).toBe(1);
  });

  it('88: una reversión parcial reabre el anticipo consumido y deja utilizable el saldo', async () => {
    const { anticipoId, document } = await fullyApplied();
    await reverse(anticipoId, document, 20);
    const advance = await readAdvance(anticipoId);
    expect(advance.estado).toBe('RESERVADO');
    expect(advance.fechaEjecucion).toBeNull();
    expect(Number(advance.saldoDisponible)).toBe(20);
    await apply(anticipoId, await purchase(20), 20);
    expect(await readAdvance(anticipoId)).toMatchObject({ estado: 'EJECUTADO' });
  });

  it('89: tras reversión completa, el valor restituido se aplica exactamente otra vez', async () => {
    const { anticipoId, document } = await fullyApplied();
    await reverse(anticipoId, document, 100);
    const [allocation] = await apply(anticipoId, await purchase(100), 100);
    expect(Number((await readMovement(allocation.movimientoId)).montoFuncional)).toBe(100);
    expect(Number((await readAdvance(anticipoId)).saldoDisponible)).toBe(0);
  });

  it('90: reintegro y refinanciación conservan el valor libro residual y su tasa', async () => {
    const anticipoId = await reserved(120, fxCurrency);
    await prisma.tasaCambio.create({
      data: { monedaOrigenId: fxCurrency, monedaDestino: 'CUP', tasa: 2,
        fechaVigencia: new Date(Date.now() - 86_400_000) },
    });
    await fund(anticipoId, 120, fxAccount);
    const refund = await prisma.$transaction(tx => devolverFondosAnticipo(tx, {
      anticipoId, tenantId, usuarioId, monto: 60, ...fxAccount, idempotencyKey: randomUUID(),
    }));
    expect(Number((await readMovement(refund.movimientoId)).valorAnticipoFuncional)).toBe(120);
    await prisma.tasaCambio.create({
      data: { monedaOrigenId: fxCurrency, monedaDestino: 'CUP', tasa: 5,
        fechaVigencia: new Date(Date.now() - 1000) },
    });
    await fund(anticipoId, 60, fxAccount);
    const [a] = await apply(anticipoId, await purchase(60, fxCurrency), 60);
    const [b] = await apply(anticipoId, await purchase(60, fxCurrency), 60);
    const applied = await Promise.all([readMovement(a.movimientoId), readMovement(b.movimientoId)]);
    expect(applied.map(m => Number(m.montoFuncional))).toEqual([210, 210]);
    expect(applied.map(m => Number(m.tasaAplicada))).toEqual([3.5, 3.5]);
    expect(applied.every(m => Boolean(m.fxEvidenceFingerprint))).toBe(true);
    expect(Number((await readAdvance(anticipoId)).saldoDisponible)).toBe(0);
  });
});
