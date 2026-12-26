import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getReporteFinancieroAction } from '../../actions';
import { TemporalDocumentSummaryPanel } from '../horario-ventas/temporal-document-summary-panel';

vi.mock('../../actions', () => ({ getReporteFinancieroAction: vi.fn() }));

const range = { start: '2026-12-01', endExclusive: '2026-12-03' };
const summary = {
  tipo: 'temporal-documental' as const,
  range: { ...range, timeZone: 'America/Havana' },
  documents: { saleCount: 1, returnCount: 0, dayScope: 'OBSERVED_DATES_ONLY' as const,
    saleDays: [{ date: range.start, count: 1 }], returnDays: [] },
  money: {
    periodCoverage: 'NOT_CERTIFIED' as const,
    original: { coverage: 'COMPLETE' as const, currencies: [
      { currency: 'CUP', minorScale: 2, salesMinor: '2250', returnsMinor: '0', netMinor: '2250' },
    ] },
    functional: { coverage: 'INCOMPLETE' as const, currencies: [] },
  },
};

function dates(start = range.start, end = range.endExclusive) {
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: start } });
  fireEvent.change(screen.getByLabelText('Hasta (fin excluido)'), { target: { value: end } });
}

function consult() {
  fireEvent.click(screen.getByRole('button', { name: 'Consultar resumen documental' }));
}

describe('TemporalDocumentSummaryPanel', () => {
  beforeEach(() => vi.resetAllMocks());
  it('consults only on explicit valid range and renders the documentary result', async () => {
    vi.mocked(getReporteFinancieroAction).mockResolvedValue({ success: true, data: summary });
    render(<TemporalDocumentSummaryPanel />);
    expect(getReporteFinancieroAction).not.toHaveBeenCalled();
    dates();
    consult();
    await waitFor(() => expect(getReporteFinancieroAction).toHaveBeenCalledWith({ tipo: 'temporal-documental', ...range }));
    expect(await screen.findByRole('region', { name: 'Resumen documental temporal' })).toBeInTheDocument();
    expect(screen.getAllByText('22.50 CUP').length).toBeGreaterThan(0);
  });
  it('validates a civil interval and clears the previous view when dates change', async () => {
    vi.mocked(getReporteFinancieroAction).mockResolvedValue({ success: true, data: summary });
    render(<TemporalDocumentSummaryPanel />);
    dates();
    consult();
    await screen.findByRole('region', { name: 'Resumen documental temporal' });
    dates('2026-12-03', '2026-12-01');
    expect(screen.queryByRole('region', { name: 'Resumen documental temporal' })).not.toBeInTheDocument();
    consult();
    expect(await screen.findByRole('alert')).toHaveTextContent('Rango civil inválido');
    expect(getReporteFinancieroAction).toHaveBeenCalledTimes(1);
  });
  it('shows an ordinary report error without displaying a previous report', async () => {
    vi.mocked(getReporteFinancieroAction).mockResolvedValue({ success: false, error: { message: 'No disponible' } });
    render(<TemporalDocumentSummaryPanel />);
    dates();
    consult();
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar el resumen documental');
    expect(screen.queryByRole('region', { name: 'Resumen documental temporal' })).not.toBeInTheDocument();
  });
});
