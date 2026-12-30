import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TemporalReportValues } from '../horario-ventas/temporal-report-values';
import { summarizeScaledOriginalAmounts } from '../../lib/temporal-scaled-original-amounts';
import { summarizeFunctionalDocumentAmounts } from '../../lib/temporal-functional-amounts';
import { summarizeDocumentaryUnits } from '../../lib/temporal-product-units';
import type { buildTemporalReportView } from '../../lib/temporal-report-view';

type ValueView = Pick<ReturnType<typeof buildTemporalReportView>, 'money' | 'units'>;

function fixture(): ValueView {
  const original = summarizeScaledOriginalAmounts([
    { kind: 'SALE', id: 'doc-one', currency: 'CUP', scale: 2, amountMinor: '9007199254740993' },
    { kind: 'RETURN', id: 'doc-two', currency: 'CUP', scale: 2, amountMinor: '0' },
    { kind: 'SALE', id: 'doc-three', currency: 'USD', scale: 3, amountMinor: '1234' },
    { kind: 'RETURN', id: 'doc-four', currency: 'USD', scale: 3, amountMinor: null },
  ]);
  const functional = summarizeFunctionalDocumentAmounts([
    { kind: 'SALE', id: 'doc-one', currency: 'CUP', scale: 4, valueMinor: null },
    { kind: 'RETURN', id: 'doc-two', currency: 'CUP', scale: 4, valueMinor: null },
    { kind: 'SALE', id: 'doc-three', currency: 'CUP', scale: 4, valueMinor: null },
    { kind: 'RETURN', id: 'doc-four', currency: 'CUP', scale: 4, valueMinor: null },
  ]);
  const units = summarizeDocumentaryUnits([
    { kind: 'SALE', id: 'line-one', productId: 'raw-product-id', unitId: 'raw-piece-id', quantityBase: '5' },
    { kind: 'RETURN', id: 'line-two', productId: 'raw-product-id', unitId: 'raw-piece-id', quantityBase: '0' },
    { kind: 'SALE', id: 'line-three', productId: 'raw-product-id', unitId: 'raw-kg-id', quantityBase: '3' },
    { kind: 'RETURN', id: 'line-four', productId: 'raw-product-id', unitId: 'raw-kg-id', quantityBase: null },
  ]);
  return {
    money: { scope: 'SELECTED_DOCUMENTS_ONLY', periodCoverage: 'NOT_CERTIFIED',
      original: { coverage: original.amounts.coverage, currencies: original.amounts.currencies,
        ticketsByCurrency: original.ticketsByCurrency, unresolvedAmounts: original.amounts.unresolved.length,
        unresolvedScales: original.diagnostics.length },
      functional: { status: 'NOT_CERTIFIED', amount: null, coverage: functional.coverage,
        currencies: functional.currencies, unresolvedAmounts: functional.unresolved.length },
      historicalEvidence: null, unresolvedSaleSources: 0, unresolvedReturnSources: 1 },
    units: { scope: 'SELECTED_DOCUMENTS_ONLY', periodCoverage: 'NOT_CERTIFIED', coverage: units.coverage,
      groups: units.groups, unresolvedLines: units.unresolved.length, unresolvedSaleSources: 0, unresolvedReturnSources: 1 },
  };
}

const labels = [
  { productId: 'raw-product-id', unitId: 'raw-piece-id', productLabel: 'Aceite', unitLabel: 'pieza' },
  { productId: 'raw-product-id', unitId: 'raw-kg-id', productLabel: 'Aceite', unitLabel: 'kg' },
];

describe('TemporalReportValues', () => {
  it('formats original money exactly per currency and scale, with zero distinct from N/D', () => {
    render(<TemporalReportValues report={fixture()} labels={labels} />);
    const cup = within(screen.getByRole('region', { name: 'Moneda original CUP' }));
    const usd = within(screen.getByRole('region', { name: 'Moneda original USD' }));
    expect(cup.getByText('Ventas documentadas').nextElementSibling).toHaveTextContent('90071992547409.93 CUP');
    expect(cup.getByText('Devoluciones documentadas').nextElementSibling).toHaveTextContent('0.00 CUP');
    expect(usd.getByText('Ventas documentadas').nextElementSibling).toHaveTextContent('1.234 USD');
    expect(usd.getByText('Neto documental').nextElementSibling).toHaveTextContent('N/D');
    expect(usd.getByText('Ticket positivo medio').nextElementSibling).toHaveTextContent('1.234 USD');
    const f = within(screen.getByRole('region', { name: 'Moneda funcional CUP' }));
    expect(f.getByText('Neto documental').nextElementSibling).toHaveTextContent('N/D');
    expect(screen.getByText('Sin consolidación entre monedas; cobertura del período no certificada.')).toBeInTheDocument();
  });

  it('keeps compatible historical product/unit groups separate without rendering internal IDs', () => {
    const { container } = render(<TemporalReportValues report={fixture()} labels={labels} />);
    const kg = within(screen.getByRole('region', { name: 'Grupo histórico 1' }));
    const pieces = within(screen.getByRole('region', { name: 'Grupo histórico 2' }));
    expect(kg.getByText('kg')).toBeInTheDocument();
    expect(kg.getByText('Neto de unidades').nextElementSibling).toHaveTextContent('N/D');
    expect(pieces.getByText('pieza')).toBeInTheDocument();
    expect(pieces.getByText('Devoluciones').nextElementSibling).toHaveTextContent('0');
    expect(pieces.getByText('Neto de unidades').nextElementSibling).toHaveTextContent('5');
    expect(container.textContent).not.toMatch(/raw-product-id|raw-piece-id|raw-kg-id|doc-one|line-one/);
  });

  it('keeps unlabeled groups distinct and does not substitute an ID as a label', () => {
    render(<TemporalReportValues report={fixture()} labels={[]} />);
    const first = within(screen.getByRole('region', { name: 'Grupo histórico 1' }));
    const second = within(screen.getByRole('region', { name: 'Grupo histórico 2' }));
    expect(first.getByText('Producto').nextElementSibling).toHaveTextContent('N/D');
    expect(second.getByText('Unidad histórica').nextElementSibling).toHaveTextContent('N/D');
    expect(first.getByText('Ventas').nextElementSibling).toHaveTextContent('3');
    expect(second.getByText('Ventas').nextElementSibling).toHaveTextContent('5');
  });
});
