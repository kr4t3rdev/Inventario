import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

describe('R31 — ámbito civil de los libros', () => {
  let prisma: typeof import('@/lib/prisma').prisma;
  let diario: typeof import('../services/libro-diario-service').obtenerLibroDiario;
  let mayor: typeof import('../services/libro-mayor-service').obtenerLibroMayor;
  let balance: typeof import('../services/balance-comprobacion-service').obtenerBalanceComprobacion;
  let tenantId: string;
  let cuentaId: string;
  let mesId: string;
  let hijoId: string;
  let diarioId: string;

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/prisma'));
    ({ obtenerLibroDiario: diario } = await import('../services/libro-diario-service'));
    ({ obtenerLibroMayor: mayor } = await import('../services/libro-mayor-service'));
    ({ obtenerBalanceComprobacion: balance } = await import('../services/balance-comprobacion-service'));
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    const tenant = await prisma.tenant.create({ data: { nombre: 'R31 libros sintéticos' } });
    tenantId = tenant.tenantId;
    const caja = await prisma.cuentaContable.create({ data: {
      tenantId, codigo: '101', nombre: 'Caja', tipo: 'ACTIVO', naturaleza: 'DEUDORA',
    } });
    cuentaId = caja.cuentaContableId;
    const capital = await prisma.cuentaContable.create({ data: {
      tenantId, codigo: '301', nombre: 'Capital', tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA',
    } });
    const libro = await prisma.diario.create({ data: { tenantId, codigo: 'AP', nombre: 'Diario', tipo: 'APERTURA_CIERRE' } });
    diarioId = libro.diarioId;
    const mes = await prisma.periodoContable.create({ data: {
      tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2026-03-01'), fechaFin: new Date('2026-03-31'),
    } });
    mesId = mes.periodoId;
    const hijo = await prisma.periodoContable.create({ data: {
      tenantId, tipo: 'DIARIO', estado: 'ABIERTO', periodoPadreId: mesId,
      fechaInicio: new Date('2026-03-15'), fechaFin: new Date('2026-03-15'),
    } });
    hijoId = hijo.periodoId;
    const abril = await prisma.periodoContable.create({ data: {
      tenantId, tipo: 'MENSUAL', estado: 'ABIERTO', fechaInicio: new Date('2026-04-01'), fechaFin: new Date('2026-04-30'),
    } });
    const entries = [
      { periodoId: mesId, fecha: '2026-03-02T12:00:00Z', monto: 50 },
      { periodoId: hijoId, fecha: '2026-03-15T12:00:00Z', monto: 100 },
      { periodoId: mesId, fecha: '2026-03-31T00:00:00Z', monto: 25 },
      { periodoId: mesId, fecha: '2026-03-31T18:30:00Z', monto: 100 },
      { periodoId: mesId, fecha: '2026-03-31T23:59:59.999Z', monto: 75 },
      { periodoId: abril.periodoId, fecha: '2026-04-01T00:00:00Z', monto: 200 },
    ];
    for (const [i, entry] of entries.entries()) {
      const asiento = await prisma.asiento.create({ data: {
        tenantId, diarioId: libro.diarioId, periodoId: entry.periodoId, numero: i + 1,
        fecha: new Date(entry.fecha), descripcion: 'Movimiento sintético', estado: 'CONTABILIZADO',
        origenTipo: 'test', origenId: String(i), hash: String(i), createdBy: 'test',
      } });
      await prisma.asientoLinea.createMany({ data: [
        { tenantId, asientoId: asiento.asientoId, cuentaId, orden: 1, debe: entry.monto, haber: 0, monedaOriginal: 'CUP', montoOriginal: entry.monto },
        { tenantId, asientoId: asiento.asientoId, cuentaId: capital.cuentaContableId, orden: 2, debe: 0, haber: entry.monto, monedaOriginal: 'CUP', montoOriginal: entry.monto },
      ] });
    }
  });

  afterAll(async () => { await prisma?.$disconnect(); });

  it('#229 el mes comprende sus propios movimientos y los del día hijo, sin duplicarlos', async () => {
    const fechaHasta = new Date('2026-03-30T23:59:59.999Z');
    const d = await diario(tenantId, { periodoId: mesId, fechaHasta });
    const b = await balance(tenantId, { periodoId: mesId, fechaHasta });
    const m = await mayor(tenantId, { cuentaId, fechaDesde: '2026-03-01T00:00:00Z', fechaHasta: fechaHasta.toISOString() });
    expect(m.totales.debe).toBe('150');
    expect(d.totales.debe).toBe(m.totales.debe);
    expect(b.totales.debe).toBe(m.totales.debe);
    expect(d.total).toBe(2);
    expect((await diario(tenantId, { periodoId: hijoId })).totales.debe).toBe('100');
    expect((await balance(tenantId, { periodoId: hijoId })).totales.debe).toBe('100');
  });

  it('#229 conserva filtro de diario y no abre ámbitos desconocidos', async () => {
    expect((await diario(tenantId, { periodoId: mesId, diarioId })).total).toBe(5);
    expect((await diario(tenantId, { periodoId: mesId, diarioId: 'sin-diario' })).total).toBe(0);
    expect((await diario(tenantId, { periodoId: 'sin-periodo' })).total).toBe(0);
    expect((await balance(tenantId, { periodoId: 'sin-periodo' })).totales.debe).toBe('0');
  });

  it('#230 el último día civil incluye todos sus movimientos, no los del siguiente día', async () => {
    const m = await mayor(tenantId, { cuentaId, fechaDesde: '2026-03-31', fechaHasta: '2026-03-31' });
    expect(m.totales.debe).toBe('200');
    expect(m.movimientos).toHaveLength(3);
    expect(m.saldoInicial).toBe('150');
    expect(m.saldoFinal).toBe('350');
    const exacto = await mayor(tenantId, { cuentaId, fechaDesde: '2026-03-31', fechaHasta: '2026-03-31T00:00:00Z' });
    expect(exacto.totales.debe).toBe('25');
    const d = await diario(tenantId, { periodoId: mesId });
    const b = await balance(tenantId, { periodoId: mesId });
    expect(d.totales.debe).toBe('350');
    expect(b.totales.debe).toBe('350');
  });
});
