/**
 * @description Test de integración real (DNC-T3.4): dos compras del mismo
 * producto a costos distintos, una venta que cruza ambos lotes y una
 * devolución parcial. Verifica stock reintegrado, allocations restauradas en
 * orden FIFO, kardex con costo ponderado, NC con serie propia, cascada
 * financiera (CxC + saldo a favor) y replay idempotente.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { DevolucionVentaService } from '@/features/ventas/services/devolucion-venta-service';
import { lockSaleMutation } from '@/features/ventas/services/sale-mutation-lock';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const stamp = Date.now();
const nuevosIds: { tenantIds: string[] } = { tenantIds: [] };

/**
 * @description Crea el escenario: compra de 3 unidades a 100 y otra de 2 a 300;
 * venta de 4 unidades (cruza ambos lotes) con factura y CxC parcialmente paga.
 */
async function crearEscenario(sufijo: string = String(stamp)) {
  const tenant = await prisma.tenant.create({
    data: { nombre: `T-DNC ${sufijo}`, slug: `t-dnc-${sufijo}` },
  });
  nuevosIds.tenantIds.push(tenant.tenantId);
  const tenantId = tenant.tenantId;

  const user = await prisma.user.create({
    data: { name: 'Tester DNC', email: `dnc-${sufijo}@test.local`, password: 'x' },
  });
  const categoria = await prisma.categoria.create({
    data: { nombre: `Cat ${sufijo}`, tenantId },
  });
  const almacen = await prisma.almacen.create({
    data: { nombre: `Alm ${sufijo}`, tenantId },
  });
  const pv = await prisma.puntoDeVenta.create({
    data: { nombre: `PV ${sufijo}`, tenantId },
  });
  const producto = await prisma.producto.create({
    data: {
      nombre: 'Prod DNC',
      precioCosto: 100,
      precioVenta: 500,
      stock: 5,
      tenant: { connect: { tenantId } },
      categoria: { connect: { catId: categoria.catId } },
      almacen: { connect: { almacenId: almacen.almacenId } },
    },
  });
  const cliente = await prisma.cliente.create({
    data: { nombre: 'Cliente DNC', tenantId },
  });

  // Lote A: 3 uds a costo 100. Lote B: 2 uds a costo 300.
  const vendor = await prisma.vendor.create({
    data: { nombre: `Proveedor ${sufijo}`, tenantId },
  });
  const compraA = await prisma.compraDocumento.create({
    data: {
      tenantId,
      proveedorId: vendor.vendorId,
      formaPago: 'EFECTIVO',
      estado: 'RECIBIDA',
    },
  });
  const compraB = await prisma.compraDocumento.create({
    data: {
      tenantId,
      proveedorId: vendor.vendorId,
      formaPago: 'EFECTIVO',
      estado: 'RECIBIDA',
    },
  });
  const itemA = await prisma.compraDocumentoItem.create({
    data: {
      compraDocumentoId: compraA.compraDocumentoId,
      tenantId,
      productoId: producto.id,
      cantidad: 3,
      precioUnitario: 100,
      totalLinea: 300,
      createdAt: new Date('2026-09-01T00:00:00Z'),
    },
  });
  const itemB = await prisma.compraDocumentoItem.create({
    data: {
      compraDocumentoId: compraB.compraDocumentoId,
      tenantId,
      productoId: producto.id,
      cantidad: 2,
      precioUnitario: 300,
      totalLinea: 600,
      createdAt: new Date('2026-09-02T00:00:00Z'),
    },
  });

  const venta = await prisma.venta.create({
    data: {
      tenantId,
      cantidad: 4,
      puntoDeVentaId: pv.pvId,
      clienteId: cliente.clienteId,
      total: 2000,
      estado: 'FACTURADA',
      metodoPago: 'CREDITO',
      esVentaUnica: true,
      items: {
        create: [
          { productoId: producto.id, cantidad: 4, precioUnitario: 500, total: 2000 },
        ],
      },
    },
    include: { items: true },
  });
  const ventaItem = venta.items[0];

  // Allocations de la venta: 3 del lote A + 1 del lote B (como haría allocateFIFO).
  await prisma.purchaseAllocation.createMany({
    data: [
      { tenantId, compraDocumentoItemId: itemA.compraDocumentoItemId, ventaItemId: ventaItem.id, cantidad: 3 },
      { tenantId, compraDocumentoItemId: itemB.compraDocumentoItemId, ventaItemId: ventaItem.id, cantidad: 1 },
    ],
  });

  // Factura + CxC con pago parcial (deuda 2000, pagado 400 → saldo 1600).
  const serie = await prisma.serieFacturacion.create({
    data: {
      tenantId,
      prefijo: 'FV',
      descripcion: 'Ventas',
      consecutivo: 2,
      esPorDefecto: true,
    },
  });
  const factura = await prisma.factura.create({
    data: {
      tenantId,
      serieId: serie.serieId,
      numeroConsecutivo: 1,
      numeroFactura: 'FV-000001',
      clienteId: cliente.clienteId,
      ventaId: venta.ventaId,
      subtotal: 2000,
      total: 2000,
      tasaCambio: 12.5,
      estado: 'PENDIENTE',
      creadoPor: user.userId,
    },
  });
  const cxc = await prisma.cuentaPorCobrar.create({
    data: {
      tenantId,
      clienteId: cliente.clienteId,
      facturaId: factura.idFactura,
      montoDeuda: 2000,
      montoPagado: 400,
      estado: 'PARCIAL',
    },
  });

  // Stock del PV reducido por la venta (5 comprados - 4 vendidos = 1).
  await prisma.stockUbicacion.create({
    data: {
      tenantId,
      productoId: producto.id,
      tipoUbicacion: 'punto_venta',
      ubicacionId: pv.pvId,
      cantidad: 5,
      cantidadDisponible: 1,
    },
  });

  return { tenantId, user, producto, venta, ventaItem, factura, cxc, pv };
}

describe('devolución FIFO con NC e idempotencia (integración real)', { timeout: 60_000 }, () => {
  afterAll(async () => {
    // Limpieza opcional: la base es descartable; se deja el rastro para inspección.
    await prisma.$disconnect();
  });

  it('devolución histórica sin asignaciones no certifica costo funcional cero', async () => {
    const { tenantId, user, venta, ventaItem, producto } = await crearEscenario(stamp + '-sin-fifo');
    await prisma.purchaseAllocation.deleteMany({ where: { tenantId, ventaItemId: ventaItem.id } });
    await prisma.producto.update({ where: { id: producto.id }, data: { precioCosto: 999 } });
    const userCtx = { userId: user.userId, role: 'admin', tenantId, isActive: true } as unknown as AuthenticatedUser;
    const result = await DevolucionVentaService.registrar({
      input: { ventaId: venta.ventaId, items: [{ ventaItemId: ventaItem.id, cantidad: 1 }], motivo: 'Histórica', preferenciaFinanciera: 'SALDO_FAVOR', idempotencyKey: crypto.randomUUID() },
      user: userCtx,
    });
    expect(await prisma.devolucionVenta.findUniqueOrThrow({ where: { devolucionId: result.devolucionId } })).toMatchObject({ costoFifoFuncional: null });
  });

  it('devuelve parcialmente y luego agota FIFO sin perder idempotencia', async () => {
    const { tenantId, user, venta } = await crearEscenario();

    const userCtx = {
      userId: user.userId,
      role: 'admin',
      tenantId,
      isActive: true,
    } as unknown as AuthenticatedUser;

    const key = crypto.randomUUID();
    const r1 = await DevolucionVentaService.registrar({
      input: {
        ventaId: venta.ventaId,
        items: [{ ventaItemId: venta.items[0].id, cantidad: 2 }],
        motivo: 'Devolución parcial de prueba',
        preferenciaFinanciera: 'SALDO_FAVOR',
        idempotencyKey: key,
      },
      user: userCtx,
    });

    // NC emitida con serie propia y tasa histórica
    expect(r1.notaCreditoId).toBeTruthy();
    const nc = await prisma.factura.findUniqueOrThrow({
      where: { idFactura: r1.notaCreditoId as string },
    });
    expect(nc.tipoDocumento).toBe('NOTA_CREDITO');
    expect(nc.numeroFactura).toBe('NC-000001');
    expect(nc.estado).toBe('PAGADA');
    expect(Number(nc.tasaCambio)).toBe(12.5);
    expect(Number(nc.total)).toBe(1000);

    // Stock reintegrado al punto de venta
    const stock = await prisma.stockUbicacion.findFirstOrThrow({
      where: { tenantId, tipoUbicacion: 'punto_venta', ubicacionId: venta.puntoDeVentaId },
    });
    expect(stock.cantidadDisponible).toBe(3); // 1 + 2 devueltas

    // FIFO: el lote viejo recupera sus unidades primero (allocation pasa 3 → 1);
    // el lote nuevo queda intacto (1). Las devueltas quedan asociadas al lote barato.
    const allocA = await prisma.purchaseAllocation.findFirstOrThrow({
      where: { tenantId, compraDocumentoItemId: (await prisma.compraDocumentoItem.findFirstOrThrow({ where: { compraDocumento: { tenantId }, cantidad: 3 } })).compraDocumentoItemId },
    });
    expect(allocA.cantidad).toBe(1);

    // Kardex: línea positiva ligada a la devolución con costo ponderado 100
    const kardex = await prisma.stockMoveLine.findMany({
      where: { tenantId, origenId: r1.devolucionId, tipoOrigen: 'VENTA' },
    });
    expect(kardex.length).toBe(1);
    expect(kardex[0].cantidad).toBe(2);
    expect(Number(kardex[0].costoUnitario)).toBe(100);

    // CxC reducida: pagado 400 + aplicado 1000 → 1400... resto saldo a favor
    // total devolución 1000, saldo era 1600 → aplicado 1000, sin excedente
    const cxc = await prisma.cuentaPorCobrar.findFirstOrThrow({
      where: { tenantId },
    });
    expect(Number(cxc.montoPagado)).toBe(1400);
    expect(r1.aplicadoCxc).toBe(1000);
    expect(r1.saldoFavor).toBe(0);

    // Replay idempotente: misma clave → misma devolución, sin duplicar efectos
    const r2 = await DevolucionVentaService.registrar({
      input: {
        ventaId: venta.ventaId,
        items: [{ ventaItemId: venta.items[0].id, cantidad: 2 }],
        motivo: 'Devolución parcial de prueba',
        preferenciaFinanciera: 'SALDO_FAVOR',
        idempotencyKey: key,
      },
      user: userCtx,
    });
    expect(r2.devolucionId).toBe(r1.devolucionId);
    expect(r2.repetida).toBe(true);

    // Misma clave con otra cantidad de la misma venta: no recupera el
    // comprobante anterior ni vuelve a modificar saldos o inventario.
    await expect(DevolucionVentaService.registrar({
      input: {
        ventaId: venta.ventaId,
        items: [{ ventaItemId: venta.items[0].id, cantidad: 1 }],
        motivo: 'Devolución parcial de prueba',
        preferenciaFinanciera: 'SALDO_FAVOR',
        idempotencyKey: key,
      },
      user: userCtx,
    })).rejects.toMatchObject({ code: 'IDEMPOTENCIA_CONFLICTO' });
    expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: stock.id } }))
      .toMatchObject({ cantidadDisponible: 3 });
    const saldoTrasConflicto = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cxc.id } });
    expect(Number(saldoTrasConflicto.montoPagado)).toBe(1400);

    const devoluciones = await prisma.devolucionVenta.findMany({ where: { tenantId } });
    expect(devoluciones).toHaveLength(1);
    const kardexTotal = await prisma.stockMoveLine.count({
      where: { tenantId, origenId: r1.devolucionId },
    });
    expect(kardexTotal).toBe(1);

    // Dos devoluciones concurrentes consumen el remanente sin sobre-restaurar
    // inventario ni borrar más cantidad FIFO de la existente.
    // Ambas caben (4 vendidas - 2 ya devueltas - 2 solicitadas = 0 restantes),
    // así que el resultado válido es que las dos terminen registradas. Cuando
    // compiten por el lock de fila, PostgreSQL puede abortar una con P2034; ese
    // rechazo es reintentable (no es sobredevolución) y completa al reintentar.
    const idempotencyKeys = [crypto.randomUUID(), crypto.randomUUID()];
    const concurrentes = await Promise.allSettled([1, 1].map((cantidad, index) =>
      DevolucionVentaService.registrar({
        input: {
          ventaId: venta.ventaId,
          items: [{ ventaItemId: venta.items[0].id, cantidad }],
          motivo: `Devolución concurrente ${index + 2}`,
          preferenciaFinanciera: 'SALDO_FAVOR',
          idempotencyKey: idempotencyKeys[index],
        },
        user: userCtx,
      }),
    ));
    expect(concurrentes.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    for (const resultado of concurrentes) {
      if (resultado.status === 'rejected') throw resultado.reason;
    }

    // Reintento con una clave ya usada: idempotente, sin efectos nuevos.
    const repetida = await DevolucionVentaService.registrar({
      input: {
        ventaId: venta.ventaId,
        items: [{ ventaItemId: venta.items[0].id, cantidad: 1 }],
        motivo: 'Devolución concurrente 2',
        preferenciaFinanciera: 'SALDO_FAVOR',
        idempotencyKey: idempotencyKeys[0],
      },
      user: userCtx,
    });
    expect(repetida.repetida).toBe(true);
    const primera = concurrentes[0];
    if (primera.status === 'rejected') throw primera.reason;
    expect(repetida.devolucionId).toBe(primera.value.devolucionId);

    const asignacionesRestantes = await prisma.purchaseAllocation.findMany({
      where: { tenantId, ventaItemId: venta.items[0].id },
    });
    expect(asignacionesRestantes).toHaveLength(0);
    expect(await prisma.devolucionVenta.count({ where: { tenantId } })).toBe(3);
    expect(await prisma.stockMoveLine.aggregate({
      where: { tenantId, tipoOrigen: 'VENTA' },
      _sum: { cantidad: true },
    })).toMatchObject({ _sum: { cantidad: 4 } });

    const restoredStock = await prisma.stockUbicacion.findFirstOrThrow({
      where: { tenantId, tipoUbicacion: 'punto_venta', ubicacionId: venta.puntoDeVentaId },
    });
    expect(restoredStock.cantidadDisponible).toBe(5);
  });

  it('devuelve 1999 centavos en dos operaciones si la venta tuvo un centavo de descuento', async () => {
    const { tenantId, user, venta, factura, cxc } = await crearEscenario(`centavo-${stamp}-${crypto.randomUUID()}`);
    await prisma.venta.update({ where: { ventaId: venta.ventaId }, data: { descuento: 1, total: 1999 } });
    await prisma.factura.update({ where: { idFactura: factura.idFactura }, data: { total: 1999 } });
    await prisma.cuentaPorCobrar.update({ where: { id: cxc.id }, data: { montoDeuda: 1999 } });
    const userCtx = { userId: user.userId, role: 'admin', tenantId, isActive: true } as AuthenticatedUser;
    const devolver = () => DevolucionVentaService.registrar({ user: userCtx, input: {
      ventaId: venta.ventaId,
      items: [{ ventaItemId: venta.items[0].id, cantidad: 2 }],
      motivo: 'Devolución parcial',
      preferenciaFinanciera: 'SALDO_FAVOR',
      idempotencyKey: crypto.randomUUID(),
    } });

    const primera = await devolver();
    const segunda = await devolver();
    expect([primera.total, segunda.total]).toEqual([1000, 999]);
    expect(await prisma.devolucionVenta.aggregate({
      where: { ventaId: venta.ventaId, tenantId }, _sum: { descuento: true, total: true },
    })).toMatchObject({ _sum: { descuento: 1, total: 1999 } });
  });

  it('dos solicitudes simultáneas con la misma clave recuperan un solo comprobante', async () => {
    const { tenantId, user, venta } = await crearEscenario(`replay-${stamp}-${crypto.randomUUID()}`);
    const userCtx = { userId: user.userId, role: 'admin', tenantId, isActive: true } as AuthenticatedUser;
    const input = {
      ventaId: venta.ventaId,
      items: [{ ventaItemId: venta.items[0].id, cantidad: 4 }],
      motivo: 'Reintento idéntico',
      preferenciaFinanciera: 'SALDO_FAVOR' as const,
      idempotencyKey: crypto.randomUUID(),
    };
    let listo!: () => void;
    let liberar!: () => void;
    const bloqueado = new Promise<void>(resolve => { listo = resolve; });
    const salida = new Promise<void>(resolve => { liberar = resolve; });
    let holderPid!: number;
    const bloqueo = prisma.$transaction(async tx => {
      await lockSaleMutation(tx, tenantId, venta.ventaId);
      const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      holderPid = holder.pid;
      await tx.$queryRaw`
        SELECT "ventaId" FROM "Venta"
        WHERE "ventaId" = ${venta.ventaId} AND "tenantId" = ${tenantId} FOR UPDATE
      `;
      listo();
      await salida;
    }, { timeout: 15_000 });
    await Promise.race([bloqueado, bloqueo]);

    // Ambas peticiones deben pasar la lectura rápida y esperar el mismo gate
    // de tenant/venta antes de que una gane; no tienen que alcanzar aún la fila.
    const solicitudes = Promise.allSettled([
      DevolucionVentaService.registrar({ input, user: userCtx }),
      DevolucionVentaService.registrar({ input, user: userCtx }),
    ]);
    try {
      await vi.waitFor(async () => {
        const [espera] = await prisma.$queryRaw<Array<{ total: bigint }>>`
          SELECT count(DISTINCT waiter.pid) AS total
          FROM pg_locks AS holder
          JOIN pg_locks AS waiter
            ON waiter.locktype = holder.locktype AND waiter.database = holder.database
            AND waiter.classid = holder.classid AND waiter.objid = holder.objid
            AND waiter.objsubid = holder.objsubid
          WHERE holder.pid = ${holderPid} AND holder.locktype = 'advisory'
            AND holder.granted AND NOT waiter.granted
        `;
        expect(Number(espera.total)).toBe(2);
      }, { timeout: 3_000, interval: 20 });
    } finally {
      liberar();
      await bloqueo;
    }

    const resultados = await solicitudes;
    expect(resultados.map(r => r.status), JSON.stringify(resultados.map(r =>
      r.status === 'rejected' ? { code: r.reason.code } : r.value))).toEqual(['fulfilled', 'fulfilled']);
    const [a, b] = resultados.map(r => (r as PromiseFulfilledResult<Awaited<
      ReturnType<typeof DevolucionVentaService.registrar>
    >>).value);
    expect(b.devolucionId).toBe(a.devolucionId);
    expect(b.notaCreditoId).toBe(a.notaCreditoId);
    expect(a.notaCreditoId).not.toBeNull();
    expect(b.total).toBe(a.total);
    expect([a, b].filter(r => r.repetida)).toHaveLength(1);
    expect(await prisma.devolucionVenta.count({ where: { tenantId } })).toBe(1);
    const stock = await prisma.stockUbicacion.findFirstOrThrow({
      where: { tenantId, tipoUbicacion: 'punto_venta', ubicacionId: venta.puntoDeVentaId },
    });
    expect(stock.cantidadDisponible).toBe(5);
  });

  it('rechaza la sobredevolución concurrente y no restaura más de lo vendido', async () => {
    const { tenantId, user, venta } = await crearEscenario(`exc-${stamp}-${Date.now()}`);
    const userCtx = {
      userId: user.userId,
      role: 'admin',
      tenantId,
      isActive: true,
    } as unknown as AuthenticatedUser;

    // Devuelve 2 de 4: quedan 2 unidades devolubles.
    await DevolucionVentaService.registrar({
      input: {
        ventaId: venta.ventaId,
        items: [{ ventaItemId: venta.items[0].id, cantidad: 2 }],
        motivo: 'Devolución previa',
        preferenciaFinanciera: 'SALDO_FAVOR',
        idempotencyKey: crypto.randomUUID(),
      },
      user: userCtx,
    });

    // Cada solicitud cabe por separado, pero juntas exceden el remanente.
    const solicitudes = [
      { cantidad: 2, idempotencyKey: crypto.randomUUID() },
      { cantidad: 2, idempotencyKey: crypto.randomUUID() },
    ];
    const concurrentes = await Promise.allSettled(
      solicitudes.map(({ cantidad, idempotencyKey }) =>
        DevolucionVentaService.registrar({
          input: {
            ventaId: venta.ventaId,
            items: [{ ventaItemId: venta.items[0].id, cantidad }],
            motivo: `Devolución excesiva ${cantidad}`,
            preferenciaFinanciera: 'SALDO_FAVOR',
            idempotencyKey,
          },
          user: userCtx,
        }),
      ),
    );

    expect(concurrentes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rechazada = concurrentes.find((result) => result.status === 'rejected');
    expect(rechazada?.status).toBe('rejected');
    expect((rechazada as PromiseRejectedResult).reason.code).toBe('CANTIDAD_EXCEDIDA');

    // El stock nunca supera lo comprado: 1 disponible + 2 + 2 devueltas = 5.
    const stock = await prisma.stockUbicacion.findFirstOrThrow({
      where: { tenantId, tipoUbicacion: 'punto_venta', ubicacionId: venta.puntoDeVentaId },
    });
    expect(stock.cantidadDisponible).toBe(5);
    expect(await prisma.devolucionVenta.count({ where: { tenantId } })).toBe(2);
    expect(await prisma.stockMoveLine.aggregate({
      where: { tenantId, tipoOrigen: 'VENTA' },
      _sum: { cantidad: true },
    })).toMatchObject({ _sum: { cantidad: 4 } });
    // Las cuatro unidades vendidas ya fueron devueltas.
    const asignaciones = await prisma.purchaseAllocation.findMany({
      where: { tenantId, ventaItemId: venta.items[0].id },
    });
    expect(asignaciones.reduce((sum, a) => sum + a.cantidad, 0)).toBe(0);
  });
});
