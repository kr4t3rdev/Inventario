import type { buildTemporalReportView } from '../../lib/temporal-report-view';
import { SURFACE_CARD_CLASS } from '../../lib/reporte-styles';
import { cn } from '@/lib/utils';

type SummaryReport = Pick<ReturnType<typeof buildTemporalReportView>, 'range' | 'documents' | 'observedShifts'>;

function SummaryValue({ label, value }: { label: string; value: number | 'N/D' }) {
  return (
    <div className="rounded-lg border border-border/60 p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** Pure presentation. Receives already-projected documentary aggregates.
 * Never infers complete period coverage, scheduled opening or a closure.
 */
export function TemporalReportSummary({ report }: { report: SummaryReport }) {
  const { range, documents, observedShifts } = report;
  const { undatedSales, unresolvedCandidates } = documents.diagnostics;
  const noShiftEvidence = observedShifts.status === 'UNKNOWN';
  return (
    <section aria-label="Resumen documental temporal" className={cn(SURFACE_CARD_CLASS, 'space-y-4 rounded-2xl border p-4')}>
      <header className="space-y-1">
        <h2 className="font-semibold">Resumen documental temporal</h2>
        <p className="text-sm text-muted-foreground">
          {range.start} a {range.endExclusive} (fin excluido) · {range.timeZone}
        </p>
        <p className="text-sm font-medium">Cobertura del período no certificada</p>
      </header>
      <dl className="grid gap-3 sm:grid-cols-3">
        <SummaryValue label="Ventas documentadas seleccionadas" value={documents.saleDocuments.total} />
        <SummaryValue label="Devoluciones documentadas seleccionadas" value={documents.returnDocuments.total} />
        <SummaryValue label="Puntos de venta con intervalos observados" value={noShiftEvidence ? 'N/D' : observedShifts.points.length} />
      </dl>
      <p className="text-sm text-muted-foreground">
        {noShiftEvidence ? 'Sin evidencia de intervalos; no implica cierre.' : 'Intervalos observados; no acreditan apertura completa.'}
      </p>
      <div className="space-y-2 border-t border-border/60 pt-3">
        <h3 className="text-sm font-medium">Diagnóstico de evidencia</h3>
        <dl className="grid gap-3 sm:grid-cols-2">
          <SummaryValue label="Ventas sin fecha en toda la empresa" value={undatedSales.count} />
          <SummaryValue label="Candidatos sin resolver en ventana de consulta" value={unresolvedCandidates.count} />
        </dl>
        <p className="text-xs text-muted-foreground">Estos diagnósticos no son totales del período civil.</p>
      </div>
    </section>
  );
}
