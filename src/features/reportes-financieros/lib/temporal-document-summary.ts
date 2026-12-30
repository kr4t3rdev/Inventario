import type { readTemporalMetricsReport } from './temporal-document-service';

type SummaryInput = Pick<Awaited<ReturnType<typeof readTemporalMetricsReport>>, 'range' | 'documents' | 'money'>;

/** Documentary totals over observed civil dates, not complete-period certification.
 * No per-product or per-PV breakdowns, source documents, costs or inferred FX.
 */
export function buildTemporalDocumentSummary({ range, documents, money }: SummaryInput) {
  const { saleDocuments, returnDocuments } = documents;
  return {
    range: { start: range.start, endExclusive: range.endExclusive, timeZone: range.timeZone },
    documents: {
      saleCount: saleDocuments.total,
      returnCount: returnDocuments.total,
      dayScope: 'OBSERVED_DATES_ONLY' as const,
      saleDays: saleDocuments.days.map(({ date, count }) => ({ date, count })),
      returnDays: returnDocuments.days.map(({ date, count }) => ({ date, count })),
    },
    money: {
      periodCoverage: money.periodCoverage,
      original: {
        coverage: money.amounts.coverage,
        currencies: money.amounts.currencies.map(({ currency, minorScale, salesMinor, returnsMinor, netMinor }) => ({
          currency, minorScale, salesMinor, returnsMinor, netMinor,
        })),
      },
      functional: {
        coverage: money.functional.coverage,
        currencies: money.functional.currencies.map(({ currency, minorScale, salesMinor, returnsMinor, netMinor }) => ({
          currency, minorScale, salesMinor, returnsMinor, netMinor,
        })),
      },
    },
  };
}
