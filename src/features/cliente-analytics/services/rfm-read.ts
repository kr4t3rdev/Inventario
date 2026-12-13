import { prisma } from '@/lib/prisma';

/** Distribución de segmentos persistidos, siempre en la empresa solicitada. */
export async function leerDistribucionRFM(tenantId: string) {
  const grupos = await prisma.clienteAnalytics.groupBy({
    by: ['segmentoRfm'], where: { tenantId, segmentoRfm: { not: null }, cliente: { tenantId } },
    _count: { segmentoRfm: true },
    orderBy: [{ _count: { segmentoRfm: 'desc' } }, { segmentoRfm: 'asc' }],
  });
  return grupos.flatMap(g => g.segmentoRfm === null ? [] : [{ segmento: g.segmentoRfm, count: g._count.segmentoRfm }]);
}
