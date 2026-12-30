import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { buildTemporalDocumentSummary } from '../../lib/temporal-document-summary';
import { TemporalDocumentSummaryView } from '../horario-ventas/temporal-document-summary-view';

type Report = ReturnType<typeof buildTemporalDocumentSummary>;
const fixture: Report = {
  range: { start: '2026-12-01', endExclusive: '2026-12-03', timeZone: 'America/Havana' },
  documents: {
    saleCount: 2, returnCount: 1, dayScope: 'OBSERVED_DATES_ONLY',
    saleDays: [{ date: '2026-12-01', count: 2 }], returnDays: [{ date: '2026-12-02', count: 1 }],
  },
  money: {
    periodCoverage: 'NOT_CERTIFIED',
    original: { coverage: 'INCOMPLETE', currencies: [
      { currency: 'CUP', minorScale: 2, salesMinor: '9007199254740993', returnsMinor: '0', netMinor: '9007199254740993' },
      { currency: 'USD', minorScale: 3, salesMinor: null, returnsMinor: '1234', netMinor: null },
    ] },
    functional: { coverage: 'INCOMPLETE', currencies: [
      { currency: 'CUP', minorScale: 4, salesMinor: { numerator: '24689', denominator: '2' },
        returnsMinor: null, netMinor: null },
    ] },
  },
};
describe('TemporalDocumentSummaryView', () => {
  it('shows observed dates and counts without claiming a complete period', () => {
    render(<TemporalDocumentSummaryView report={fixture} />);
    expect(screen.getByText('Cobertura del período no certificada')).toBeInTheDocument();
    expect(screen.getByText('Ventas documentadas').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Devoluciones documentadas').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByRole('table', { name: 'Fechas observadas' })).toHaveTextContent('2026-12-01');
    expect(screen.getByRole('table', { name: 'Fechas observadas' })).toHaveTextContent('2026-12-02');
    expect(screen.getByText(/fin excluido.*America\/Havana/)).toBeInTheDocument();
  });
  it('formats exact currencies separately, rounds only for display and distinguishes N/D from zero', () => {
    render(<TemporalDocumentSummaryView report={fixture} />);
    const cup = within(screen.getByRole('region', { name: 'Moneda original CUP' }));
    const usd = within(screen.getByRole('region', { name: 'Moneda original USD' }));
    const functional = within(screen.getByRole('region', { name: 'Moneda funcional CUP' }));
    expect(cup.getByText('Ventas').nextElementSibling).toHaveTextContent('90071992547409.93 CUP');
    expect(cup.getByText('Devoluciones').nextElementSibling).toHaveTextContent('0.00 CUP');
    expect(usd.getByText('Ventas').nextElementSibling).toHaveTextContent('N/D');
    expect(usd.getByText('Devoluciones').nextElementSibling).toHaveTextContent('1.234 USD');
    expect(functional.getByText('Ventas').nextElementSibling).toHaveTextContent('1.2345 CUP');
    expect(functional.getByText('Neto').nextElementSibling).toHaveTextContent('N/D');
  });
  it('labels a report without observed documents as incomplete evidence rather than a certified zero', () => {
    render(<TemporalDocumentSummaryView report={{ ...fixture,
      documents: { ...fixture.documents, saleCount: 0, returnCount: 0, saleDays: [], returnDays: [] },
      money: { ...fixture.money, original: { coverage: 'NO_DOCUMENTS', currencies: [] },
        functional: { coverage: 'NO_DOCUMENTS', currencies: [] } },
    }} />);
    expect(screen.getByText('Ventas documentadas').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('Sin fechas documentadas observadas')).toBeInTheDocument();
    expect(screen.getByText('Importes originales: N/D')).toBeInTheDocument();
    expect(screen.getByText('Valoración funcional: N/D')).toBeInTheDocument();
    expect(screen.getByText('Cobertura del período no certificada')).toBeInTheDocument();
  });
});
