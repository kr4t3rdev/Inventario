import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TemporalReportSummary } from '../horario-ventas/temporal-report-summary';
import { buildTemporalCalendarReport } from '../../lib/temporal-calendar-report';
import { assembleCivilObservedShiftReport } from '../../lib/temporal-civil-shift-report';
import type { buildTemporalReportView } from '../../lib/temporal-report-view';

type SummaryView = Pick<ReturnType<typeof buildTemporalReportView>, 'range' | 'documents' | 'observedShifts'>;

const range = { start: '2026-12-01', endExclusive: '2026-12-03', timeZone: 'America/New_York' };
const date = (value: string) => new Date(value);

function fixture(observed: boolean): SummaryView {
  const shifts = assembleCivilObservedShiftReport({
    status: observed ? 'OBSERVED_INTERVALS' : 'UNKNOWN',
    unresolved: [],
    points: observed ? [{ pointOfSaleId: 'fixture-pv-id', milliseconds: 3600000,
      intervals: [{ start: date('2026-12-01T14:00:00Z'), endExclusive: date('2026-12-01T15:00:00Z'), sources: [] }],
    }] : [],
  }, range);
  return {
    range,
    documents: {
      saleDocuments: buildTemporalCalendarReport(observed ? [date('2026-12-01T14:30:00Z')] : [], range),
      returnDocuments: buildTemporalCalendarReport([], range),
      diagnostics: {
        undatedSales: { scope: 'TENANT_WIDE_NOT_CIVIL_PERIOD', count: 2 },
        unresolvedCandidates: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', count: 1 },
      },
    },
    observedShifts: {
      range: shifts.range, status: shifts.status, coverage: shifts.coverage, points: shifts.points,
      unresolvedCandidates: { scope: 'QUERY_ENVELOPE_NOT_CIVIL_PERIOD', count: 0 },
    },
  };
}

describe('TemporalReportSummary', () => {
  const value = (label: string) => screen.getByText(label).nextElementSibling;

  it('shows selected document counts and observed points without certifying opening', () => {
    render(<TemporalReportSummary report={fixture(true)} />);
    expect(screen.getByRole('region', { name: 'Resumen documental temporal' })).toBeInTheDocument();
    expect(value('Ventas documentadas seleccionadas')).toHaveTextContent('1');
    expect(value('Devoluciones documentadas seleccionadas')).toHaveTextContent('0');
    expect(value('Puntos de venta con intervalos observados')).toHaveTextContent('1');
    expect(screen.getByText('Cobertura del período no certificada')).toBeInTheDocument();
    expect(screen.getByText('2026-12-01 a 2026-12-03 (fin excluido) · America/New_York')).toBeInTheDocument();
    expect(screen.queryByText('fixture-pv-id')).not.toBeInTheDocument();
  });

  it('distinguishes zero selected documents from unknown opening evidence', () => {
    render(<TemporalReportSummary report={fixture(false)} />);
    expect(value('Ventas documentadas seleccionadas')).toHaveTextContent('0');
    expect(value('Devoluciones documentadas seleccionadas')).toHaveTextContent('0');
    expect(value('Puntos de venta con intervalos observados')).toHaveTextContent('N/D');
    expect(screen.getByText('Sin evidencia de intervalos; no implica cierre.')).toBeInTheDocument();
    expect(screen.getByText('Cobertura del período no certificada')).toBeInTheDocument();
  });

  it('keeps unresolved diagnostics distinct from the chosen period', () => {
    render(<TemporalReportSummary report={fixture(false)} />);
    expect(value('Ventas sin fecha en toda la empresa')).toHaveTextContent('2');
    expect(value('Candidatos sin resolver en ventana de consulta')).toHaveTextContent('1');
    expect(screen.getByText('Estos diagnósticos no son totales del período civil.')).toBeInTheDocument();
  });
});
