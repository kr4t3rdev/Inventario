import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma';

export interface HistorialCompras {
  clienteId: string;
  compras: { fecha: Date; neto: number }[];
}

/** Centavos netos por compra efectiva; devoluciones sin alterar saldo ni puntos. */
export async function cargarHistorialCompras(tenantId: string, ahora: Date): Promise<HistorialCompras[]> {
  const where: Prisma.VentaWhereInput = {
    tenantId, estado: { in: ['ENTREGADA', 'FACTURADA'] }, deletedAt: null,
    total: { not: null, gte: 0 },
  };
  const clientes = await prisma.cliente.findMany({
    where: { tenantId, OR: [{ Venta: { some: where } }, { analytics: { is: { tenantId } } }] },
    select: {
      clienteId: true,
      Venta: { where, select: {
        total: true, costoVentaFecha: true, createdAt: true,
        devoluciones: { where: { tenantId, estado: 'REGISTRADA', createdAt: { lte: ahora } }, select: { total: true } },
      } },
    },
  });
  return clientes.map(cliente => ({
    clienteId: cliente.clienteId,
    compras: cliente.Venta.flatMap(venta => {
      const fecha = venta.costoVentaFecha ?? venta.createdAt;
      if (venta.total === null || fecha > ahora) return [];
      const devuelto = venta.devoluciones.reduce((suma, devolucion) => suma + devolucion.total, 0);
      const neto = venta.total - devuelto;
      // Una devolución total retira la compra del historial analítico.
      if (neto < 0 || (devuelto > 0 && neto === 0)) return [];
      return [{ fecha, neto }];
    }).sort((a, b) => a.fecha.getTime() - b.fecha.getTime()),
  }));
}
