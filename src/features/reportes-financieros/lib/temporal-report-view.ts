import type { readTemporalMetricsReport } from './temporal-document-service';

type Report = Awaited<ReturnType<typeof readTemporalMetricsReport>>;
type Calendar = Report['documents']['saleDocuments'];

function calendar({ range, metric, dayScope, opening, total, hours, weekdayHours, days }: Calendar) {
  return { range, metric, dayScope, opening, total, hours, weekdayHours, days };
}

/**
 * Aggregate presentation projection only. Documentary coverage is not civil
 * period completeness. Preserve exact values/nulls; never expose per-document
 * evidence, infer opening, sum incompatible currencies/units or activate forecasts.
 */
export function buildTemporalReportView(report: Report) {
  const { range, documents, observedShifts, units, money, observedDaySales } = report;
  return {
    range,
    documents: {
      saleDocuments: calendar(documents.saleDocuments),
      returnDocuments: calendar(documents.returnDocuments),
      diagnostics: {
        undatedSales: { scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD' as const, count: documents.diagnostics.undatedSaleDocumentsTenantWide },
        unresolvedCandidates: { scope: documents.diagnostics.unresolvedCandidateFacts.scope,
          count: documents.diagnostics.unresolvedCandidateFacts.facts.length },
      },
    },
    observedShifts: {
      range: observedShifts.range, status: observedShifts.status, coverage: observedShifts.coverage,
      points: observedShifts.points,
      unresolvedCandidates: { scope: observedShifts.unresolvedCandidateShifts.scope,
        count: observedShifts.unresolvedCandidateShifts.shifts.length },
    },
    observedDaySales: {
      range: observedDaySales.range, metric: observedDaySales.metric, coverage: observedDaySales.coverage,
      points: observedDaySales.points,
      unresolvedCandidates: { scope: observedDaySales.unresolvedCandidateShifts.scope,
        count: observedDaySales.unresolvedCandidateShifts.shifts.length },
    },
    units: {
      scope: units.scope, periodCoverage: units.periodCoverage, coverage: units.coverage,
      groups: units.groups, unresolvedLines: units.unresolved.length,
      unresolvedSaleSources: units.unresolvedSaleSources.length,
      unresolvedReturnSources: units.unresolvedReturnSources.length,
    },
    money: {
      scope: money.scope, periodCoverage: money.periodCoverage,
      original: {
        coverage: money.amounts.coverage, currencies: money.amounts.currencies,
        ticketsByCurrency: money.ticketsByCurrency, unresolvedAmounts: money.amounts.unresolved.length,
        unresolvedScales: money.diagnostics.length,
      },
      functional: {
        status: money.functional.status, amount: money.functional.amount,
        coverage: money.functional.coverage, currencies: money.functional.currencies,
        unresolvedAmounts: money.functional.unresolved.length,
      },
      historicalEvidence: money.historicalEvidence,
      unresolvedSaleSources: money.unresolvedSaleSources.length,
      unresolvedReturnSources: money.unresolvedReturnSources.length,
    },
  };
}
