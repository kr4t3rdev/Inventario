/**
 * @description Job nocturno de actualización de analytics.
 *
 * Se ejecuta diariamente (cron) para actualizar RFM, CLV, basket analysis,
 * cohortes y detección de churn sin afectar el rendimiento del checkout.
 *
 * @module features/cliente-analytics/jobs/analytics-nightly-job
 */

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { getTenantContext } from '@/lib/db/tenant-context';
import { calcularRFMCompleto, diasDesdeUltimaCompra, cohorteAdquisicion, ticketPromedio, repeatPurchaseRate } from '../services/rfm-calculator';
import { calcularCLV, frecuenciaAnual } from '../services/clv-calculator';
import { cargarHistorialCompras, type HistorialCompras } from '../services/historial-compras';
import { analizarCohortes } from '../services/coorte-analyzer';
import { predecirChurn } from '../services/churn-predictor';
import { analizarCesta } from '../services/basket-analyzer';
import type { BasketItem } from '../services/basket-analyzer';

type Etapa = 'historial' | 'rfm' | 'basket' | 'cohortes' | 'churn';
type EstadoEtapa = 'ok' | 'error' | 'omitida';
export interface ResumenJobAnalytics {
  estado: 'exito' | 'parcial' | 'fallo' | 'ocupado';
  clientesActualizados: number;
  basketParesActualizados: number;
  cohortesActualizadas: number;
  churnClientesActualizados: number;
  etapas: Record<Etapa, EstadoEtapa>;
  errores: string[];
}

function resumenVacio(): ResumenJobAnalytics {
  return {
    estado: 'fallo', clientesActualizados: 0, basketParesActualizados: 0,
    cohortesActualizadas: 0, churnClientesActualizados: 0,
    etapas: { historial: 'omitida', rfm: 'omitida', basket: 'omitida', cohortes: 'omitida', churn: 'omitida' },
    errores: [],
  };
}

export async function adquirirLockAnalytics(tx: Prisma.TransactionClient, tenantId: string) {
  const lockKey = JSON.stringify(['crm-analytics', tenantId]);
  const [lock] = await tx.$queryRaw<Array<{ locked: boolean; ahora: Date }>>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) AS locked, clock_timestamp() AS ahora`;
  return lock;
}

/** Lock transaccional compartido por la entrada manual y cron. */
export async function ejecutarJobAnalyticsNocturno(options: { tenantId: string }): Promise<ResumenJobAnalytics> {
  const vacio = resumenVacio();
  if (typeof options?.tenantId !== 'string' || !options.tenantId.trim()) {
    vacio.errores.push('Tenant obligatorio');
    return vacio;
  }
  const { tenantId } = options;
  const contexto = getTenantContext();
  if (contexto && contexto.tenantId !== tenantId) {
    vacio.errores.push('Tenant incompatible con el contexto');
    return vacio;
  }
  try {
    return await prisma.$transaction(async tx => {
      const lock = await adquirirLockAnalytics(tx, tenantId);
      if (!lock?.locked) return { ...vacio, estado: 'ocupado', errores: ['Ejecución ya en curso'] };
      return ejecutarEtapas(tx, tenantId);
    }, { maxWait: 2000, timeout: 30_000, isolationLevel: 'RepeatableRead' });
  } catch (error) {
    // Si la transacción expiró o no confirmó, ningún contador se considera persistido.
    vacio.errores.push(`Error en transacción: ${error instanceof Error ? error.message : 'Unknown error'}`);
    return vacio;
  }
}

async function ejecutarEtapas(tx: Prisma.TransactionClient, tenantId: string): Promise<ResumenJobAnalytics> {
  const resumen = resumenVacio();
  const ahora = new Date();
  async function etapa<T>(nombre: Etapa, fn: () => Promise<T>): Promise<T | undefined> {
    // Un fallo SQL deja abortada la tx hasta recuperar el savepoint fijo.
    await tx.$executeRawUnsafe('SAVEPOINT analytics_stage');
    let resultado: T;
    try {
      resultado = await fn();
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT analytics_stage');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT analytics_stage');
      resumen.etapas[nombre] = 'error';
      resumen.errores.push(`Error en ${nombre}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return undefined;
    }
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT analytics_stage');
    resumen.etapas[nombre] = 'ok';
    return resultado;
  }
  const historiales = await etapa('historial', () => cargarHistorialCompras(tx, tenantId, ahora));
  if (historiales) {
    resumen.clientesActualizados = await etapa('rfm', () => actualizarRFMClientes(tx, tenantId, historiales, ahora)) ?? 0;
  }
  resumen.basketParesActualizados = await etapa('basket', () => actualizarBasketAnalysis(tx, tenantId, ahora)) ?? 0;
  if (historiales) {
    resumen.cohortesActualizadas = await etapa('cohortes', () => actualizarCohortes(tx, tenantId, historiales, ahora)) ?? 0;
    if (resumen.etapas.rfm === 'ok') {
      resumen.churnClientesActualizados = await etapa('churn', () => detectarChurnClientes(tx, tenantId, historiales, ahora)) ?? 0;
    }
  }
  const exitos = [resumen.etapas.rfm, resumen.etapas.basket, resumen.etapas.cohortes, resumen.etapas.churn].filter(s => s === 'ok').length;
  resumen.estado = resumen.errores.length === 0 ? 'exito' : exitos > 0 ? 'parcial' : 'fallo';
  return resumen;
}

/** Persiste RFM y CLV derivados de compras efectivas, no de contadores CDP. */
async function actualizarRFMClientes(tx: Prisma.TransactionClient, tenantId: string, historiales: HistorialCompras[], ahora: Date): Promise<number> {
  let count = 0;
  for (const { clienteId, compras } of historiales) {
    const frecuencia = compras.length;
    if (frecuencia === 0) {
      const reset = await tx.clienteAnalytics.updateMany({
        where: { tenantId, clienteId },
        data: { ultimaCompra: null, diasDesdeUltima: null, totalCompras: 0, totalGastado: 0,
          ticketPromedio: null, segmentoRfm: null, scoreLealtad: null, clv: null, clvProyectado: null,
          cohorteAdquisicion: null, diasHastaSegunda: null, repeatPurchaseRate: 0,
          probabilidadChurn: null, senalesChurn: [] },
      });
      count += reset.count;
      continue;
    }

    const primera = compras[0].fecha;
    const ultimaCompra = compras[frecuencia - 1].fecha;
    const recencia = diasDesdeUltimaCompra(ultimaCompra, ahora);
    const monetario = compras.reduce((suma, compra) => suma + compra.neto, 0);
    const rfm = calcularRFMCompleto({ recencia, frecuencia, monetario });
    const tPromedio = ticketPromedio(monetario, frecuencia);
    const diasDesdePrimera = Math.max(1, diasDesdeUltimaCompra(primera, ahora));
    const clvResult = calcularCLV({
      ticketPromedio: tPromedio ?? 0, frecuenciaAnual: frecuenciaAnual(frecuencia, diasDesdePrimera),
      margenBruto: 0.25, vidaEsperadaAnios: 3, totalGastado: monetario,
      totalCompras: frecuencia, diasDesdePrimeraCompra: diasDesdePrimera,
    });
    const datos = {
      ultimaCompra, diasDesdeUltima: recencia, totalCompras: frecuencia,
      totalGastado: monetario, ticketPromedio: tPromedio, segmentoRfm: rfm.segmento,
      scoreLealtad: rfm.scoreLealtad, clv: clvResult.clvHistorico / 100,
      clvProyectado: clvResult.clvProyectado / 100,
      cohorteAdquisicion: cohorteAdquisicion(primera),
      diasHastaSegunda: frecuencia > 1 ? diasDesdeUltimaCompra(primera, compras[1].fecha) : null,
      repeatPurchaseRate: repeatPurchaseRate(frecuencia),
    };
    await tx.clienteAnalytics.upsert({
      where: { clienteId, tenantId },
      create: { tenantId, clienteId, ...datos },
      update: datos,
    });
    count++;
  }
  return count;
}

/**
 * @description Actualiza el basket analysis con datos recientes.
 * @param {string} tenantId - Tenant específico.
 * @returns {Promise<number>} Cantidad de pares actualizados.
 */
async function actualizarBasketAnalysis(tx: Prisma.TransactionClient, tenantId: string, ahora: Date): Promise<number> {
  // Obtener items de ventas de los últimos 90 días
  const fechaCorte = new Date(ahora.getTime() - 90 * 86_400_000);

  const ventas = await tx.venta.findMany({
    where: {
      tenantId,
      OR: [
        { costoVentaFecha: { gte: fechaCorte, lte: ahora } },
        { costoVentaFecha: null, createdAt: { gte: fechaCorte, lte: ahora } },
      ],
      estado: { in: ['ENTREGADA', 'FACTURADA'] },
      deletedAt: null,
    },
    select: {
      ventaId: true,
      total: true,
      items: { where: { producto: { tenantId } }, select: { id: true, productoId: true, cantidad: true } },
      devoluciones: { where: { tenantId, estado: 'REGISTRADA', createdAt: { lte: ahora } },
        select: { total: true, items: { select: { ventaItemId: true, cantidad: true } } } },
      producto: { select: { id: true, tenantId: true } },
      _count: { select: { items: true } },
    },
  });

  const items: BasketItem[] = [];
  for (const venta of ventas) {
    const devuelto = venta.devoluciones.reduce((suma, d) => suma + d.total, 0);
    if (venta.total !== null && devuelto > 0 && devuelto >= venta.total) continue;
    const cantidades = new Map<string, number>();
    for (const d of venta.devoluciones) for (const i of d.items) {
      cantidades.set(i.ventaItemId, (cantidades.get(i.ventaItemId) ?? 0) + i.cantidad);
    }
    // Las ventas simples antiguas almacenan el producto directamente.
    // Nunca sustituir líneas cruzadas descartadas por un producto de otro tenant.
    if (venta._count.items === 0 && venta.producto?.tenantId === tenantId) {
      items.push({ ventaId: venta.ventaId, productoId: venta.producto.id });
    }
    for (const item of venta.items) {
      if ((cantidades.get(item.id) ?? 0) >= item.cantidad) continue;
      items.push({
        ventaId: venta.ventaId,
        productoId: item.productoId,
      });
    }
  }

  const resultado = analizarCesta(items, 0.01, 0.1);

  // Reemplazar la foto completa elimina pares que ya no cumplen los umbrales.
  // La transacción evita dejar una foto vacía o parcial ante un fallo.
  await tx.basketAnalysis.deleteMany({ where: { tenantId } });
  if (resultado.pares.length === 0) return 0;
  const persisted = await tx.basketAnalysis.createMany({
    data: resultado.pares.map(par => ({ tenantId, ...par })),
  });
  return persisted.count;
}

/** Cohorte agregada: el canal de adquisición no se infiere del canal preferido. */
async function actualizarCohortes(tx: Prisma.TransactionClient, tenantId: string, historiales: HistorialCompras[], ahora: Date): Promise<number> {
  const miembros = historiales.filter(h => h.compras.length > 0).map(({ clienteId, compras }) => ({
    clienteId, primeraCompra: compras[0].fecha,
    compras: compras.map(c => c.fecha),
    totalGastado: compras.reduce((suma, c) => suma + c.neto, 0),
    canalAdquisicion: 'TODOS',
  }));
  const data = analizarCohortes(miembros, ahora).map(c => ({
    ...c, tenantId, canalAdquisicion: 'TODOS',
    ltvPromedio: c.ltvPromedio === null ? null : c.ltvPromedio / 100,
    aovPromedio: c.aovPromedio === null ? null : c.aovPromedio / 100,
  }));
  // Elimina también las antiguas filas agregadas NULL (NULL no es único en PostgreSQL).
  await tx.cohorteAnalytics.deleteMany({ where: { tenantId } });
  if (data.length === 0) return 0;
  return (await tx.cohorteAnalytics.createMany({ data })).count;
}

/** Detecta churn con historial neto y señales de engagement persistidas. */
async function detectarChurnClientes(tx: Prisma.TransactionClient, tenantId: string, historiales: HistorialCompras[], ahora: Date): Promise<number> {
  const activos = historiales.filter(h => h.compras.length > 0);
  if (activos.length === 0) return 0;
  const [perfiles, cupones, misiones] = await Promise.all([
    tx.clienteLealtad.findMany({ where: { tenantId }, select: { clienteId: true, puntosGanados: true, tierActual: true } }),
    tx.cuponUso.groupBy({ by: ['clienteId'], where: { tenantId, clienteId: { not: null } }, _count: { _all: true } }),
    tx.progresoMision.groupBy({ by: ['clienteId'], where: { tenantId, completado: true }, _count: { _all: true } }),
  ]);
  const perfilPorCliente = new Map(perfiles.map(p => [p.clienteId, p]));
  const cuponesPorCliente = new Map(cupones.map(c => [c.clienteId, c._count._all]));
  const misionesPorCliente = new Map(misiones.map(m => [m.clienteId, m._count._all]));

  for (const { clienteId, compras } of activos) {
    const suma = (lista: HistorialCompras['compras']) => lista.reduce((total, c) => total + c.neto, 0);
    const ventana = (dias: number) => compras.filter(c => ahora.getTime() - c.fecha.getTime() <= dias * 86_400_000);
    const ultimos30 = ventana(30);
    const ultimos60 = ventana(60);
    const perfil = perfilPorCliente.get(clienteId);
    const churnResult = predecirChurn({
      diasDesdeUltimaCompra: diasDesdeUltimaCompra(compras[compras.length - 1].fecha, ahora),
      totalCompras: compras.length, totalGastado: suma(compras),
      ticketPromedio: ticketPromedio(suma(ultimos30), ultimos30.length),
      comprasUltimos30Dias: ultimos30.length, comprasUltimos60Dias: ultimos60.length,
      comprasUltimos90Dias: ventana(90).length,
      gastoUltimos30Dias: suma(ultimos30), gastoUltimos60Dias: suma(ultimos60),
      puntosLealtad: perfil?.puntosGanados ?? 0, tierActual: perfil?.tierActual ?? null,
      cuponesRedimidos: cuponesPorCliente.get(clienteId) ?? 0,
      misionesCompletadas: misionesPorCliente.get(clienteId) ?? 0,
    });
    await tx.clienteAnalytics.update({
      where: { clienteId, tenantId },
      data: { probabilidadChurn: churnResult.probabilidadChurn, senalesChurn: churnResult.senales.map(senal => ({ ...senal })) },
    });
  }
  return activos.length;
}
