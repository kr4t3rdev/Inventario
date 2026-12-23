import type { Prisma } from '@/generated/prisma/client';

export interface HistorialCompras {
  clienteId: string;
  compras: { fecha: Date; neto: number }[];
}

/** Centavos netos por compra efectiva; devoluciones sin alterar saldo ni puntos. */
export async function cargarHistorialCompras(tx: Prisma.TransactionClient, tenantId: string, ahora: Date): Promise<HistorialCompras[]> {
  const where: Prisma.VentaWhereInput = {
    tenantId, estado: { in: ['ENTREGADA', 'FACTURADA'] }, deletedAt: null,
    total: { not: null, gte: 0 },
  };
  const clientes = await tx.cliente.findMany({
    where: { tenantId, OR: [{ Venta: { some: where } }, { analytics: { is: { tenantId } } }] },
    select: {
      clienteId: true,
      Venta: { where, select: {
        total: true, costoVentaFecha: true, createdAt: true,
        items: { select: { id: true, cantidad: true } },
        devoluciones: { where: { tenantId, estado: 'REGISTRADA', createdAt: { lte: ahora } },
          select: { total: true, items: { select: { ventaItemId: true, cantidad: true } } } },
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
      // La compra efectiva desaparece si se reembolsó todo el neto o se
      // devolvieron todas las líneas (incluso gratis o con transporte retenido).
      const cantidades = new Map<string, number>();
      for (const d of venta.devoluciones) for (const i of d.items) {
        cantidades.set(i.ventaItemId, (cantidades.get(i.ventaItemId) ?? 0) + i.cantidad);
      }
      const agotada = venta.items.length > 0 &&
        venta.items.every(i => (cantidades.get(i.id) ?? 0) >= i.cantidad);
      if (agotada || neto < 0 || (devuelto > 0 && neto === 0)) return [];
      return [{ fecha, neto }];
    }).sort((a, b) => a.fecha.getTime() - b.fecha.getTime()),
  }));
}
