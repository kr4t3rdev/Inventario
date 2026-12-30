import type { buildTemporalDocumentSummary } from '../../lib/temporal-document-summary';
import { presentExactMinorRational, type ExactMinorRational } from '../../lib/temporal-rational-presentation';
import { SURFACE_CARD_CLASS } from '../../lib/reporte-styles';
import { cn } from '@/lib/utils';

type Report = ReturnType<typeof buildTemporalDocumentSummary>;
type Coverage = Report['money']['original']['coverage'];

const coverageText: Record<Coverage, string> = {
  COMPLETE: 'Importes de documentos seleccionados acreditados',
  INCOMPLETE: 'Evidencia monetaria incompleta',
  NO_DOCUMENTS: 'Sin documentos seleccionados',
};

function Value({ label, value }: { label: string; value: string | number | null }) {
  return <div><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{value ?? 'N/D'}</dd></div>;
}

function amount(value: ExactMinorRational | null, scale: number | null, currency: string) {
  return value === null || scale === null ? null : presentExactMinorRational(value, scale) + ' ' + currency;
}

const rational = (value: string | null): ExactMinorRational | null =>
  value === null ? null : { numerator: value, denominator: '1' };

/** Documentary summary only: observations and exact monetary groups.
 * No catalog, point-of-sale, unit or source-document detail.
 */
export function TemporalDocumentSummaryView({ report }: { report: Report }) {
  const { range, documents, money } = report;
  const sales = new Map(documents.saleDays.map(row => [row.date, row.count]));
  const returns = new Map(documents.returnDays.map(row => [row.date, row.count]));
  const dates = [...new Set([...sales.keys(), ...returns.keys()])].sort();
  const card = cn(SURFACE_CARD_CLASS, 'space-y-2 rounded-xl border p-3');
  return (
    <section aria-label="Resumen documental temporal" className={cn(SURFACE_CARD_CLASS, 'space-y-4 rounded-2xl border p-4')}>
      <header>
        <h2 className="font-semibold">Resumen documental temporal</h2>
        <p className="text-sm text-muted-foreground">{range.start} a {range.endExclusive} (fin excluido) · {range.timeZone}</p>
        <p className="text-sm font-medium">Cobertura del período no certificada</p>
      </header>
      <dl className="grid gap-3 sm:grid-cols-2">
        <Value label="Ventas documentadas" value={documents.saleCount} />
        <Value label="Devoluciones documentadas" value={documents.returnCount} />
      </dl>
      {dates.length ? (
        <table aria-label="Fechas observadas" className="w-full text-left text-sm">
          <thead><tr><th scope="col">Fecha</th><th scope="col">Ventas</th><th scope="col">Devoluciones</th></tr></thead>
          <tbody>{dates.map(date => <tr key={date}>
            <th scope="row" className="font-normal">{date}</th>
            <td>{sales.get(date) ?? 'N/D'}</td><td>{returns.get(date) ?? 'N/D'}</td>
          </tr>)}</tbody>
        </table>
      ) : <p className="text-sm text-muted-foreground">Sin fechas documentadas observadas</p>}
      <p className="text-xs text-muted-foreground">Solo fechas observadas; no acredita apertura ni cierre.</p>
      <h3 className="font-medium">Importes originales por moneda</h3>
      <p className="text-sm text-muted-foreground">{coverageText[money.original.coverage]}. Sin suma entre monedas.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {money.original.currencies.map(group => (
          <section key={group.currency} aria-label={'Moneda original ' + group.currency} className={card}>
            <h4 className="font-medium">Moneda original {group.currency}</h4>
            <dl className="grid gap-2">
              <Value label="Ventas" value={amount(rational(group.salesMinor), group.minorScale, group.currency)} />
              <Value label="Devoluciones" value={amount(rational(group.returnsMinor), group.minorScale, group.currency)} />
              <Value label="Neto" value={amount(rational(group.netMinor), group.minorScale, group.currency)} />
            </dl>
          </section>
        ))}
      </div>
      {!money.original.currencies.length && <p>Importes originales: N/D</p>}
      <h3 className="font-medium">Valoración funcional documentada</h3>
      <p className="text-sm text-muted-foreground">{coverageText[money.functional.coverage]}. Sin total consolidado.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {money.functional.currencies.map(group => (
          <section key={group.currency} aria-label={'Moneda funcional ' + group.currency} className={card}>
            <h4 className="font-medium">Moneda funcional {group.currency}</h4>
            <dl className="grid gap-2">
              <Value label="Ventas" value={amount(group.salesMinor, group.minorScale, group.currency)} />
              <Value label="Devoluciones" value={amount(group.returnsMinor, group.minorScale, group.currency)} />
              <Value label="Neto" value={amount(group.netMinor, group.minorScale, group.currency)} />
            </dl>
          </section>
        ))}
      </div>
      {!money.functional.currencies.length && <p>Valoración funcional: N/D</p>}
    </section>
  );
}
