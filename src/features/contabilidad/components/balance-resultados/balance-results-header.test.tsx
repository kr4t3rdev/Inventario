import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BalanceResultsHeader } from './balance-results-header';
import { formatAccountingDate } from './formatters';

describe('BalanceResultsHeader', () => {
  it('no presenta CUP ni fechas ficticias mientras falta el reporte', () => {
    const { container } = render(
      <BalanceResultsHeader
        data={null}
        activeView="balance"
        year="2026"
        yearOptions={[2026]}
        currentYear={2026}
        isLoading={false}
        onYearChange={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('Sin configurar')).toBeInTheDocument();
    expect(screen.getAllByText('Sin cálculo')).toHaveLength(1);
    expect(screen.getByText('Sin consulta')).toBeInTheDocument();
    expect(screen.getAllByText('Pendiente')).toHaveLength(2);
    expect(within(container).queryByText('CUP')).not.toBeInTheDocument();
  });

  it('muestra la hora de consulta separada de la fecha de corte', () => {
    render(
      <BalanceResultsHeader
        data={null} activeView="balance" year="2026" yearOptions={[2026]} currentYear={2026}
        isLoading={false} onYearChange={vi.fn()} onRetry={vi.fn()}
        lastUpdatedAt="2026-09-01T12:00:00.000Z"
      />,
    );
    expect(screen.getByText(formatAccountingDate('2026-09-01T12:00:00.000Z', true))).toBeInTheDocument();
  });

  it('usa superficies del tema y evita forzar el modo oscuro', () => {
    const { container } = render(
      <BalanceResultsHeader
        data={null} activeView="balance" year="2026" yearOptions={[2026]} currentYear={2026}
        isLoading={false} onYearChange={vi.fn()} onRetry={vi.fn()}
      />,
    );
    expect(container.querySelector('header')).toHaveClass('bg-white', 'dark:bg-slate-950');
    expect(container.querySelector('header')).not.toHaveClass('text-white');
  });
});
