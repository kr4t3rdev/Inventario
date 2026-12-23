import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from './ci/disposable-database.cjs';
import { createPrismaClient } from '../src/lib/db/create-prisma-client';

type Scenario = 'valid' | 'retry' | 'refund' | 'cashback';
type Fixture = { tenantId: string; clienteId: string; cuponId: string; programaId: string };

/** Snapshot read-only, invoked in a tsx child rather than Playwright's CJS transformer. */
export async function snapshotCrmScenario(scenario: Scenario, { tenantId, clienteId, cuponId, programaId }: Fixture) {
  assertDisposableDatabase(process.env);
  if (process.env.E2E_CRM_FIXTURES !== '1' || !/^e2e-[a-f0-9-]{36}$/.test(tenantId)) {
    throw new Error('CRM snapshot requires a disposable fixture.');
  }
  const db = createPrismaClient();
  try {
    const [identity] = await db.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity, process.env);
    const ventas = await db.venta.findMany({ where: { tenantId, clienteId },
      select: { ventaId: true, total: true, descuento: true, montoEfectivo: true, cdpCompraProcesada: true, cdpImporteRevertido: true, cdpFrecuenciaRevertida: true, estado: true, items: { select: { id: true } } } });
    const usos = await db.cuponUso.findMany({ where: { tenantId, cuponId },
      select: { clienteId: true, ventaId: true, descuentoAplicado: true, canal: true } });
    const puntos = await db.historialPuntos.findMany({ where: { tenantId, clienteId, programaId },
      select: { referenciaId: true, puntos: true, saldoAcumulado: true, tipo: true } });
    const cliente = await db.cliente.findUniqueOrThrow({ where: { tenantId, clienteId },
      select: { totalComprado: true, cantidadCompras: true } });
    const cupon = await db.cupon.findUniqueOrThrow({ where: { tenantId, cuponId }, select: { vecesUsado: true } });
    const devoluciones = await db.devolucionVenta.findMany({ where: { tenantId, venta: { tenantId, clienteId } },
      select: { total: true, estado: true, montoSaldoFavor: true, facturaNotaCredito: { select: { total: true, tipoDocumento: true } } } });
    const perfil = await db.clienteLealtad.findFirst({ where: { tenantId, clienteId, programaId },
      select: { saldoPuntos: true, puntosGanados: true } });
    const cashbackUsos = scenario === 'cashback' ? await db.cuponUso.findMany({ where: { tenantId, cuponId },
      select: { usoId: true, cashbackPuntos: true, cashbackProgramaId: true, cashbackMoneda: true, cashbackBaseCentavos: true,
        cashbackRecompensaCentavos: true, cashbackLineas: { select: { ventaItemId: true, cantidadOriginal: true, baseElegibleCentavos: true } } } }) : [];
    const eventos = scenario === 'cashback' ? await db.eventoLealtadOutbox.findMany({ where: { tenantId, clienteId },
      select: { tipo: true, datos: true, estado: true } }) : [];
    const ventaIds = ventas.map(v => v.ventaId);
    const facturas = scenario === 'cashback' ? await db.factura.findMany({
      where: { tenantId, ventaId: { in: ventaIds } },
      select: { ventaId: true, total: true, descuento: true },
    }) : [];
    const conciliaciones = scenario === 'cashback' ? await db.reconciliacionVenta.findMany({
      where: { tenantId, ventaId: { in: ventaIds } }, select: { ventaId: true, monto: true },
    }) : [];
    return { ventas, usos, puntos, cliente, cupon, perfil, cashbackUsos, eventos,
      facturas: facturas.map(f => ({ ...f, total: Number(f.total), descuento: Number(f.descuento) })),
      conciliaciones: conciliaciones.map(c => ({ ...c, monto: Number(c.monto) })), devoluciones: devoluciones.map(d => ({
      ...d, facturaNotaCredito: d.facturaNotaCredito && {
        ...d.facturaNotaCredito, total: d.facturaNotaCredito.total.toString(),
      },
    })) };
  } finally {
    await db.$disconnect();
  }
}

