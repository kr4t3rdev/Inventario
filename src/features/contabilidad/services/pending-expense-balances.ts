import { APPLIED_EXPENSE_RECONCILIATION_STATES } from "../domain/expense-reconciliation-states";
import { prisma } from '@/lib/prisma';
import { endOfDay } from '@/lib/date-range';

const expenseEvidenceSelect = {
  monto: true, montoConvertido: true, functionalCurrency: true, rateEffectiveAt: true,
  fxProvenanceKind: true, fxProvenanceSource: true, fxCatalogRateId: true,
  fxEvidenceFingerprint: true, fxEvidenceVersion: true, moneda: true, tasaCambio: true,
} as const;

export async function queryPendingExpenseRows(params: { tenantId: string; fechaDesde?: string | null; fechaHasta?: string | null }) {
  const tenantId = params.tenantId;
  // ── Query GastosDE ──
  const exclusionCxP = {
    cuentaPorPagar: {
      is: { tenantId, deletedAt: null, estado: { in: ['PENDIENTE', 'PARCIAL'] } },
    },
  };
  const whereDE: any = { tenantId, NOT: exclusionCxP };
  if (params.fechaDesde || params.fechaHasta) {
    whereDE.createdAt = {};
    if (params.fechaDesde)
      whereDE.createdAt.gte = new Date(params.fechaDesde);
    if (params.fechaHasta)
        whereDE.createdAt.lte = endOfDay(params.fechaHasta);
  }

  // ── Query GastoCompra (compras de productos) ──
  const whereGC: any = {
    tenantId,
    deletedAt: null,
    NOT: exclusionCxP,
  };
  if (params.fechaDesde || params.fechaHasta) {
    whereGC.fechaCompra = {};
    if (params.fechaDesde)
      whereGC.fechaCompra.gte = new Date(params.fechaDesde);
    if (params.fechaHasta)
        whereGC.fechaCompra.lte = endOfDay(params.fechaHasta);
  }

  // ── Query PagoSalario (salarios de empleados) ──
  const wherePS: any = { tenantId };
  if (params.fechaDesde || params.fechaHasta) {
    wherePS.createdAt = {};
    if (params.fechaDesde)
      wherePS.createdAt.gte = new Date(params.fechaDesde);
    if (params.fechaHasta)
        wherePS.createdAt.lte = endOfDay(params.fechaHasta);
  }

  // ── Query CompraServicio (servicios recibidos de proveedores) ──
  const whereCS: any = { tenantId };
  if (params.fechaDesde || params.fechaHasta) {
    whereCS.fechaServicio = {};
    if (params.fechaDesde)
      whereCS.fechaServicio.gte = new Date(params.fechaDesde);
    if (params.fechaHasta)
        whereCS.fechaServicio.lte = endOfDay(params.fechaHasta);
  }

  // ── Query VentaServicios (costo de servicios vendidos) ──
  const whereVS: any = { tenantId, costo: { gt: 0 } };
  if (params.fechaDesde || params.fechaHasta) {
    whereVS.createdAt = {};
    if (params.fechaDesde)
      whereVS.createdAt.gte = new Date(params.fechaDesde);
    if (params.fechaHasta)
        whereVS.createdAt.lte = endOfDay(params.fechaHasta);
  }

  // Traer todos los tipos y unificarlos
  const [
    gastosDERaw,
    gastosCompraRaw,
    pagosSalarioRaw,
    comprasServicioRaw,
    ventasServicioRaw,
    reconciliadosServicioIds,
    reconciliadosVentaServicioIds,
  ] = await Promise.all([
    prisma.gastosDE.findMany({
      where: whereDE,
      orderBy: { createdAt: "desc" },
      include: {
        reconciliaciones: {
          where: {
            tenantId,
            estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] },
          },
          select: expenseEvidenceSelect,
        },
      },
    }),
    prisma.gastoCompra.findMany({
      where: whereGC,
      orderBy: { fechaCompra: "desc" },
      include: {
        compraDocumento: { select: { moneda: true } },
        reconciliaciones: {
          where: {
            tenantId,
            estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] },
          },
          select: expenseEvidenceSelect,
        },
        vendor: { select: { nombre: true } },
        producto: { select: { nombre: true } },
      },
    }),
    prisma.pagosalario.findMany({
      where: wherePS,
      orderBy: { createdAt: "desc" },
      include: {
        ReconciliacionGasto: {
          where: {
            tenantId,
            estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] },
          },
          select: expenseEvidenceSelect,
        },
        empleado: { select: { nombre: true, apellido: true, cargo: true } },
      },
    }),
    prisma.compraServicio.findMany({
      where: whereCS,
      orderBy: { fechaServicio: "desc" },
      include: {
        servicio: { select: { nombre: true } },
        proveedor: { select: { nombre: true } },
      },
    }),
    prisma.ventaServicios.findMany({
      where: whereVS,
      orderBy: { createdAt: "desc" },
      include: {
        servicio: { select: { nombre: true } },
        cliente: { select: { nombre: true } },
      },
    }),
            prisma.reconciliacionGasto.findMany({
      where: {
        tenantId,
        tipoGasto: "servicio",
        estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] },
      },
      select: { referenciaId: true, ...expenseEvidenceSelect },
    }),
    prisma.reconciliacionGasto.findMany({
      where: {
        tenantId,
        tipoGasto: "venta_servicio",
        estado: { in: [...APPLIED_EXPENSE_RECONCILIATION_STATES] },
      },
      select: { referenciaId: true, ...expenseEvidenceSelect },
    }),
  ]);

  return { gastosDERaw, gastosCompraRaw, pagosSalarioRaw, comprasServicioRaw, ventasServicioRaw, reconciliadosServicioIds, reconciliadosVentaServicioIds };
}
