import type { readTemporalDocumentReport } from './temporal-document-service';

type DocumentaryReport = Awaited<ReturnType<typeof readTemporalDocumentReport>>;

const observedHours = (hours: readonly number[]) => hours.map((duration, hour) => ({
  hour,
  // Null = no observed evidence, not zero business opening or confirmed closure.
  observedMilliseconds: duration > 0 ? duration : null,
}));

/**
 * Neutral presentation DTO for existing documentary evidence.
 * Counts remain counts, not revenue or units; observed duration remains per
 * point and is never a certified schedule or denominator between points.
 */
export function buildTemporalDocumentDisplay(report: DocumentaryReport) {
  return {
    range: { ...report.range },
    documentSeries: [
      { kind: 'PRODUCT_SALE_DOCUMENTS' as const, ...report.documents.saleDocuments },
      { kind: 'PRODUCT_RETURN_DOCUMENTS' as const, ...report.documents.returnDocuments },
    ],
    openingEvidence: {
      status: report.observedShifts.status,
      coverage: report.observedShifts.coverage,
      points: report.observedShifts.points.map((point) => ({
        pointOfSaleId: point.pointOfSaleId,
        observedMilliseconds: point.milliseconds,
        hours: observedHours(point.hours),
        days: point.days.map(({ date, hours }) => ({ date, hours: observedHours(hours) })),
      })),
    },
    diagnostics: {
      documents: report.documents.diagnostics,
      shifts: report.observedShifts.unresolvedCandidateShifts,
    },
  };
}
