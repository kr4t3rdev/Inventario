import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { registrarCompraEnPerfil } from '../services/cdp-perfil-service';

assertDisposableDatabase(process.env);
let db: PrismaClient;
let verified = false;
const tenantId = crypto.randomUUID();
const clienteId = crypto.randomUUID();
const pvId = crypto.randomUUID();
const anterior = new Date('2026-11-30T00:00:00Z');
const reciente = new Date('2026-12-01T00:00:00Z');
const scope = { tenantId, clienteId };
const perfil = () => db.cliente.findUniqueOrThrow({ where: { clienteId } });
const crear = (total: number, costoVentaFecha = reciente, cdpCompraProcesada?: boolean | null) => db.venta.create({ data: {
  ...scope, puntoDeVentaId: pvId, cantidad: 1, total, costoVentaFecha, cdpCompraProcesada,
} });
const contar = (ventaId: string) => db.$transaction(tx => registrarCompraEnPerfil(tx, { ...scope, ventaId }));

describe('CDP real sin ledger de puntos', () => {
  beforeAll(async () => {
    const { PrismaClient } = await import('@/generated/prisma');
    db = new PrismaClient();
    const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    verified = true;
    await db.tenant.create({ data: { tenantId, nombre: 'CDP test' } });
    await db.puntoDeVenta.create({ data: { tenantId, pvId, nombre: 'Caja' } });
    await db.cliente.create({ data: { ...scope, nombre: 'Cliente test' } });
  });
  afterAll(async () => {
    try {
      if (verified) {
        await db.venta.deleteMany({ where: { tenantId } });
        await db.cliente.deleteMany({ where: { tenantId } });
        await db.puntoDeVenta.deleteMany({ where: { tenantId } });
        await db.tenant.deleteMany({ where: { tenantId } });
      }
    } finally { await db?.$disconnect(); }
  });
  it('concurrente: inicializa nulos, cuenta dos ventas distintas y no duplica replay', async () => {
    const a = await crear(199), b = await crear(101, anterior);
    const result = await Promise.all([contar(a.ventaId), contar(a.ventaId), contar(b.ventaId)]);
    expect(result.filter(Boolean)).toHaveLength(2);
    expect(await perfil()).toMatchObject({ totalComprado: 300, cantidadCompras: 2, ultimaCompra: reciente });
    expect(await db.historialPuntos.count({ where: scope })).toBe(0);
  });
  it('no recontabiliza históricos ni ventas de otro tenant, rollback permite retry', async () => {
    const viejo = await crear(100, anterior, null), v = await crear(50, anterior);
    expect(await contar(viejo.ventaId)).toBe(false);
    expect(await db.$transaction(tx => registrarCompraEnPerfil(tx, { ...scope, tenantId: 'ajeno', ventaId: v.ventaId }))).toBe(false);
    await expect(db.$transaction(async tx => {
      await registrarCompraEnPerfil(tx, { ...scope, ventaId: v.ventaId });
      throw new Error('rollback CDP');
    })).rejects.toThrow('rollback CDP');
    expect(await perfil()).toMatchObject({ totalComprado: 300, cantidadCompras: 2, ultimaCompra: reciente });
    expect(await db.venta.findUniqueOrThrow({ where: { ventaId: v.ventaId } })).toMatchObject({ cdpCompraProcesada: false });
    expect(await contar(v.ventaId)).toBe(true);
    expect(await perfil()).toMatchObject({ totalComprado: 350, cantidadCompras: 3, ultimaCompra: reciente });
  });
});
