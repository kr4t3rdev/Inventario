import { prisma } from '@/lib/prisma';

const redondearRatio = (n: number, d: number) => d > 0 ? Math.round(n / d * 10_000) / 10_000 : 0;

export async function leerKPIsFidelizacion(tenantId: string) {
  // Los numeradores y denominadores deben observar la misma foto de la empresa.
  return prisma.$transaction(async tx => {
    const clientes = { tenantId, cliente: { tenantId } };
    const compradores = { ...clientes, totalCompras: { gte: 1 } };
    const [totalClientes, recurrentes, inactivos, promedios, lealtad] = await Promise.all([
      tx.clienteAnalytics.count({ where: compradores }),
      tx.clienteAnalytics.count({ where: { ...compradores, totalCompras: { gte: 2 } } }),
      tx.clienteAnalytics.count({ where: { ...compradores, diasDesdeUltima: { gte: 90 } } }),
      tx.clienteAnalytics.aggregate({ where: clientes, _avg: { clv: true, ticketPromedio: true } }),
      tx.clienteLealtad.aggregate({
        where: { ...clientes, programa: { tenantId } },
        _count: { _all: true },
        _sum: { puntosGanados: true, puntosCanjeados: true },
      }),
    ]);
    const ganados = lealtad._sum.puntosGanados ?? 0;
    const canjeados = lealtad._sum.puntosCanjeados ?? 0;
    return {
      repeatPurchaseRate: redondearRatio(recurrentes, totalClientes),
      churnRate: redondearRatio(inactivos, totalClientes),
      redemptionRate: redondearRatio(canjeados, ganados),
      // Campo legacy: diferencia histórica, no mide puntos expirados ni saldo.
      breakage: ganados - canjeados,
      clvPromedio: promedios._avg.clv ?? null,
      aovPromedio: promedios._avg.ticketPromedio ?? null,
      totalClientes,
      clientesConLealtad: lealtad._count._all,
    };
  }, { isolationLevel: 'RepeatableRead' });
}
