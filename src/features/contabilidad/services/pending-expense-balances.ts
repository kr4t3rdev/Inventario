import { APPLIED_EXPENSE_RECONCILIATION_STATES } from "../domain/expense-reconciliation-states";
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { exchangeRateProvider } from './exchange-rate-provider';
import { resolveAppliedReconciliationAmount } from '../domain/applied-reconciliation-amount';
import { endOfDay } from '@/lib/date-range';

const expenseEvidenceSelect = {
  monto: true, montoConvertido: true, functionalCurrency: true, rateEffectiveAt: true,
  fxProvenanceKind: true, fxProvenanceSource: true, fxCatalogRateId: true,
  fxEvidenceFingerprint: true, fxEvidenceVersion: true, moneda: true, tasaCambio: true,
} as const;

interface ExpenseReconciliationAmount {
  monto: unknown;
  montoConvertido?: unknown;
  moneda?: string | null;
  functionalCurrency?: string | null;
  tasaCambio?: unknown;
  rateEffectiveAt?: Date | null;
  fxProvenanceKind?: string | null;
  fxProvenanceSource?: string | null;
  fxCatalogRateId?: string | null;
  fxEvidenceFingerprint?: string | null;
  fxEvidenceVersion?: number | null;
}


/**
 * @description Converts an applied expense payment to the tenant's functional currency.
 * @param {ExpenseReconciliationAmount} row - Persisted payment and optional legacy FX evidence.
 * @returns {number} Applied payment amount in the tenant's functional currency.
 */
function getAppliedExpenseAmount(row: ExpenseReconciliationAmount): number {
  const amount = resolveAppliedReconciliationAmount(row);
  if (amount == null) {
    throw new ActionError(
      'No se puede calcular el saldo: existe un gasto pagado sin evidencia de conversión.',
      'FX_EVIDENCE_MISSING',
    );
  }
  return amount;
}

/**
 * @description Calculates an expense's open balance from all persisted reconciliation rows.
 * @param {number} grossAmount - Original expense amount.
 * @param {ExpenseReconciliationAmount[]} reconciliations - Applied payments.
 * @returns {number} Non-negative open balance rounded to cents.
 */
export function calculateOpenExpenseBalance(
  grossAmount: number,
  reconciliations: ExpenseReconciliationAmount[],
): number {
  const applied = reconciliations.reduce(
    (sum, row) => sum + getAppliedExpenseAmount(row),
    0,
  );
  return Math.max(0, Math.round((grossAmount - applied) * 100) / 100);
}

/**
 * @description Calculates an open balance from an already-verified functional payment total.
 * @param {number} grossAmount - Gross amount in functional currency.
 * @param {number} appliedAmount - Previously validated payment total in functional currency.
 * @returns {number} Non-negative open balance rounded to cents.
 */
export function calculateOpenExpenseBalanceFromAppliedAmount(
  grossAmount: number,
  appliedAmount: number,
): number {
  return Math.max(0, Math.round((grossAmount - appliedAmount) * 100) / 100);
}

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

type ExpenseRows = Awaited<ReturnType<typeof queryPendingExpenseRows>>;
export async function calculatePendingExpenseTotals(params: { tenantId: string; soloNoReconciliados?: boolean }, data: {
  gastosCompra: ExpenseRows['gastosCompraRaw']; comprasServicio: ExpenseRows['comprasServicioRaw'];
  ventasServicio: ExpenseRows['ventasServicioRaw']; reconciliadosServicioIds: ExpenseRows['reconciliadosServicioIds'];
  reconciliadosVentaServicioIds: ExpenseRows['reconciliadosVentaServicioIds'];
}) {
  const { gastosCompra, comprasServicio, ventasServicio, reconciliadosServicioIds, reconciliadosVentaServicioIds } = data;
  const tenantId = params.tenantId;
  const policy = await prisma.tenantAccountingPolicy.findUnique({
    where: { tenantId },
    select: { functionalCurrencyCode: true },
  });
  const monedaFuncional = policy?.functionalCurrencyCode?.trim().toUpperCase() ?? 'CUP';
  const tasasPorMoneda = new Map<string, Promise<number>>();
  const convertGrossToFunctionalCurrency = async (
    amount: number,
    currency: string | null | undefined,
    boundaryAt: Date,
  ): Promise<number> => {
    const monedaOrigen = currency?.trim().toUpperCase() || monedaFuncional;
    if (monedaOrigen === monedaFuncional) return amount;
    const rateKey = `${monedaOrigen}:${boundaryAt.toISOString()}`;
    let tasaPromise = tasasPorMoneda.get(rateKey);
    if (!tasaPromise) {
      tasaPromise = exchangeRateProvider.getRateAsOf({
        sourceCurrency: monedaOrigen,
        targetCurrency: monedaFuncional,
        boundaryAt,
      }).then((tasaPublicada) => {
        if (!tasaPublicada) {
          throw new ActionError(
            `No hay tasa de cambio publicada para ${monedaOrigen} → ${monedaFuncional}; no se puede calcular el saldo pendiente`,
            'VALIDATION_ERROR',
          );
        }
        return tasaPublicada.tasa;
      });
      tasasPorMoneda.set(rateKey, tasaPromise);
    }
    return amount * await tasaPromise;
  };
  const [
    totalFuncionalPorServicio,
    totalFuncionalPorCompra,
    costoFuncionalPorVentaServicio,
  ] = await Promise.all([
    Promise.all(comprasServicio.map(async (row: any) => [
      row.compraServicioId,
      await convertGrossToFunctionalCurrency(
        Number(row.total ?? 0),
        row.moneda,
        row.fechaServicio ?? row.createdAt,
      ),
    ] as const)),
    Promise.all(gastosCompra.map(async (row: any) => [
      row.gastoCompraId,
      await convertGrossToFunctionalCurrency(
        Number(row.total ?? 0),
        row.compraDocumento?.moneda,
        row.fechaCompra,
      ),
    ] as const)),
    Promise.all(ventasServicio.map(async (row: any) => [
      row.ventaServicioId,
      await convertGrossToFunctionalCurrency(
        Number(row.costo ?? 0) * Number(row.cantidad ?? 1),
        row.moneda,
        row.createdAt,
      ),
    ] as const)),
  ]);
  const totalFuncionalByService = new Map(totalFuncionalPorServicio);
  const totalFuncionalByPurchase = new Map(totalFuncionalPorCompra);
  const costoFuncionalBySaleService = new Map(costoFuncionalPorVentaServicio);

  const buildAppliedByReference = (
    rows: Array<ExpenseReconciliationAmount & { referenciaId: string | null }>,
  ) => {
    const amounts = new Map<string, number>();
    for (const row of rows) {
      if (!row.referenciaId) continue;
      amounts.set(
        row.referenciaId,
        (amounts.get(row.referenciaId) ?? 0) + getAppliedExpenseAmount(row),
      );
    }
    return amounts;
  };
  const expenseServiceIds = new Set(comprasServicio.map(row => row.compraServicioId));
  const appliedByService = buildAppliedByReference(reconciliadosServicioIds.filter(row => expenseServiceIds.has(row.referenciaId)));
  const saleServiceIds = new Set(ventasServicio.map(row => row.ventaServicioId));
  const appliedBySaleService = buildAppliedByReference(reconciliadosVentaServicioIds.filter(row => saleServiceIds.has(row.referenciaId)));
  const comprasServicioFiltradas = comprasServicio.filter((g: any) => {
    const balance = calculateOpenExpenseBalanceFromAppliedAmount(
      totalFuncionalByService.get(g.compraServicioId) ?? 0,
      appliedByService.get(g.compraServicioId) ?? 0,
    );
    return !params.soloNoReconciliados || balance > 0.1;
  });
  const ventasServicioFiltradas = ventasServicio.filter((g: any) => {
    const balance = calculateOpenExpenseBalanceFromAppliedAmount(
      costoFuncionalBySaleService.get(g.ventaServicioId) ?? 0,
      appliedBySaleService.get(g.ventaServicioId) ?? 0,
    );
    return !params.soloNoReconciliados || balance > 0.1;
  });

  return { totalFuncionalByService, totalFuncionalByPurchase, costoFuncionalBySaleService, appliedByService, appliedBySaleService, comprasServicioFiltradas, ventasServicioFiltradas };
}
