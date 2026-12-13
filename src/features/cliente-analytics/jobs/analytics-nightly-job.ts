/**
 * @description Job nocturno de actualización de analytics.
 *
 * Se ejecuta diariamente (cron) para actualizar RFM, CLV, basket analysis,
 * cohortes y detección de churn sin afectar el rendimiento del checkout.
 *
 * @module features/cliente-analytics/jobs/analytics-nightly-job
 */

import { prisma } from '@/lib/prisma';
import { calcularRFMCompleto, diasDesdeUltimaCompra, cohorteAdquisicion, ticketPromedio, repeatPurchaseRate } from '../services/rfm-calculator';
import { calcularCLV, frecuenciaAnual } from '../services/clv-calculator';
import { cargarHistorialCompras, type HistorialCompras } from '../services/historial-compras';
import { analizarCohortes } from '../services/coorte-analyzer';
import { predecirChurn } from '../services/churn-predictor';
import { analizarCesta } from '../services/basket-analyzer';
import type { BasketItem } from '../services/basket-analyzer';

/**
 * @description Ejecuta el job nocturno completo de analytics.
 * @param {object} options - Opciones del job.
 * @param {string} options.tenantId - Tenant que se actualiza.
 * @returns {Promise<object>} Resumen de lo procesado.
 */
export async function ejecutarJobAnalyticsNocturno(options: { tenantId: string }): Promise<{
  clientesActualizados: number;
  basketParesActualizados: number;
  cohortesActualizadas: number;
  errores: string[];
}> {
  const errores: string[] = [];
  if (typeof options?.tenantId !== 'string' || !options.tenantId.trim()) {
    return { clientesActualizados: 0, basketParesActualizados: 0, cohortesActualizadas: 0, errores: ['Tenant obligatorio'] };
  }

  try {
    // 1. Actualizar RFM y CLV de todos los clientes activos
    const ahora = new Date();
    const historiales = await cargarHistorialCompras(options.tenantId, ahora);
    const clientesActualizados = await actualizarRFMClientes(options.tenantId, historiales, ahora);

    // 2. Ejecutar basket analysis incremental
    const basketParesActualizados = await actualizarBasketAnalysis(options.tenantId);

    const cohortesActualizadas = await actualizarCohortes(options.tenantId, historiales, ahora);

    // 4. Detectar churn
    await detectarChurnClientes(options.tenantId);

    return { clientesActualizados, basketParesActualizados, cohortesActualizadas, errores };
  } catch (error) {
    errores.push(`Error en job nocturno: ${error instanceof Error ? error.message : 'Unknown error'}`);
    return { clientesActualizados: 0, basketParesActualizados: 0, cohortesActualizadas: 0, errores };
  }
}

/** Persiste RFM y CLV derivados de compras efectivas, no de contadores CDP. */
async function actualizarRFMClientes(tenantId: string, historiales: HistorialCompras[], ahora: Date): Promise<number> {
  let count = 0;
  for (const { clienteId, compras } of historiales) {
    const frecuencia = compras.length;
    if (frecuencia === 0) {
      const reset = await prisma.clienteAnalytics.updateMany({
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
    await prisma.clienteAnalytics.upsert({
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
async function actualizarBasketAnalysis(tenantId: string): Promise<number> {
  // Obtener items de ventas de los últimos 90 días
  const fechaCorte = new Date();
  fechaCorte.setDate(fechaCorte.getDate() - 90);

  const ventas = await prisma.venta.findMany({
    where: {
      tenantId,
      createdAt: { gte: fechaCorte },
      estado: { in: ['ENTREGADA', 'FACTURADA'] },
      deletedAt: null,
    },
    select: {
      ventaId: true,
      items: { where: { producto: { tenantId } }, select: { productoId: true } },
      producto: { select: { id: true, tenantId: true } },
      _count: { select: { items: true } },
    },
  });

  const items: BasketItem[] = [];
  for (const venta of ventas) {
    // Las ventas simples antiguas almacenan el producto directamente.
    // Nunca sustituir líneas cruzadas descartadas por un producto de otro tenant.
    if (venta._count.items === 0 && venta.producto?.tenantId === tenantId) {
      items.push({ ventaId: venta.ventaId, productoId: venta.producto.id });
    }
    for (const item of venta.items) {
      items.push({
        ventaId: venta.ventaId,
        productoId: item.productoId,
      });
    }
  }

  const resultado = analizarCesta(items, 0.01, 0.1);

  // Reemplazar la foto completa elimina pares que ya no cumplen los umbrales.
  // La transacción evita dejar una foto vacía o parcial ante un fallo.
  return prisma.$transaction(async (tx) => {
    await tx.basketAnalysis.deleteMany({ where: { tenantId } });
    if (resultado.pares.length === 0) return 0;
    const persisted = await tx.basketAnalysis.createMany({
      data: resultado.pares.map(par => ({ tenantId, ...par })),
    });
    return persisted.count;
  });
}

/** Cohorte agregada: el canal de adquisición no se infiere del canal preferido. */
async function actualizarCohortes(tenantId: string, historiales: HistorialCompras[], ahora: Date): Promise<number> {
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
  return prisma.$transaction(async tx => {
    // Elimina también las antiguas filas agregadas NULL (NULL no es único en PostgreSQL).
    await tx.cohorteAnalytics.deleteMany({ where: { tenantId } });
    if (data.length === 0) return 0;
    return (await tx.cohorteAnalytics.createMany({ data })).count;
  });
}

/**
 * @description Detecta clientes en riesgo de churn y actualiza sus registros.
 * @param {string} tenantId - Tenant específico.
 * @returns {Promise<void>}
 */
async function detectarChurnClientes(tenantId: string): Promise<void> {
  const analyticsList = await prisma.clienteAnalytics.findMany({
    where: {
      tenantId,
      totalCompras: { gte: 1 },
    },
  });

  for (const record of analyticsList) {
    try {
      const churnInput = {
        diasDesdeUltimaCompra: record.diasDesdeUltima ?? 9999,
        totalCompras: record.totalCompras,
        totalGastado: record.totalGastado,
        ticketPromedio: record.ticketPromedio,
        comprasUltimos30Dias: 0, // Simplificado; se puede mejorar con query adicional
        comprasUltimos60Dias: 0,
        comprasUltimos90Dias: 0,
        gastoUltimos30Dias: 0,
        gastoUltimos60Dias: 0,
        puntosLealtad: 0,
        tierActual: null,
        cuponesRedimidos: 0,
        misionesCompletadas: 0,
      };

      const churnResult = predecirChurn(churnInput);

      await prisma.clienteAnalytics.update({
        where: { analyticsId: record.analyticsId },
        data: {
          probabilidadChurn: churnResult.probabilidadChurn,
          senalesChurn: churnResult.senales as any,
        },
      });
    } catch (err) {
      // Silenciar errores individuales
    }
  }
}
