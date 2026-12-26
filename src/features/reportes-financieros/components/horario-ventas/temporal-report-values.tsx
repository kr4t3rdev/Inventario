import type { buildTemporalReportView } from '../../lib/temporal-report-view';
import { presentExactMinorRational } from '../../lib/temporal-rational-presentation';
import { SURFACE_CARD_CLASS } from '../../lib/reporte-styles';
import { cn } from '@/lib/utils';

type ValueReport = Pick<ReturnType<typeof buildTemporalReportView>, 'money' | 'units'>;
interface HistoricalGroupLabel {
  productId: string;
  unitId: string;
  productLabel: string;
  unitLabel: string;
}

function original(minor: string | null, scale: number | null, currency: string, denominator = '1') {
  return minor === null || scale === null ? 'N/D'
    : presentExactMinorRational({ numerator: minor, denominator }, scale) + ' ' + currency;
}

function Value({ label, value }: { label: string; value: string | null }) {
  return <div><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value ?? 'N/D'}</dd></div>;
}

/** Pure presentation: labels are supplied for historical groups; no catalog
 * lookup or unit conversion. Unknown labels never fall back to internal IDs.
 */
export function TemporalReportValues({ report, labels }: { report: ValueReport; labels: readonly HistoricalGroupLabel[] }) {
  const { money, units } = report;
  const card = cn(SURFACE_CARD_CLASS, 'rounded-xl border p-3');
  return (
    <section aria-label="Importes y unidades documentadas" className="space-y-4">
      <h2 className="font-semibold">Importes documentales por moneda</h2>
      <p className="text-sm text-muted-foreground">Sin consolidación entre monedas; cobertura del período no certificada.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {money.original.currencies.map(group => {
          const amount = (minor: string | null, denominator?: string) => original(minor, group.minorScale, group.currency, denominator);
          const ticket = money.original.ticketsByCurrency.find(row => row.currency === group.currency)?.ticket;
          return (
            <section key={group.currency} aria-label={'Moneda original ' + group.currency} className={card}>
              <h3 className="font-medium">Moneda original {group.currency}</h3>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                <Value label="Ventas documentadas" value={amount(group.salesMinor)} />
                <Value label="Devoluciones documentadas" value={amount(group.returnsMinor)} />
                <Value label="Neto documental" value={amount(group.netMinor)} />
                <Value label="Ticket positivo medio" value={ticket ? amount(ticket.numeratorMinor, String(ticket.denominator)) : null} />
              </dl>
            </section>
          );
        })}
      </div>
      {!money.original.currencies.length && <p className="text-sm text-muted-foreground">Importes originales: N/D con la evidencia disponible.</p>}
      <h3 className="font-medium">Valoración funcional documentada (sin total consolidado)</h3>
      <div className="grid gap-3 md:grid-cols-2">
        {money.functional.currencies.map(group => {
          const amount = (value: string | null) => value === null ? null : value + ' ' + group.currency;
          return (
            <section key={group.currency} aria-label={'Moneda funcional ' + group.currency} className={card}>
              <h4 className="font-medium">Moneda funcional {group.currency}</h4>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                <Value label="Ventas documentadas" value={amount(group.display.sales)} />
                <Value label="Devoluciones documentadas" value={amount(group.display.returns)} />
                <Value label="Neto documental" value={amount(group.display.net)} />
                <Value label="Ticket positivo medio" value={amount(group.display.ticket)} />
              </dl>
            </section>
          );
        })}
      </div>
      {!money.functional.currencies.length && <p className="text-sm text-muted-foreground">Valoración funcional: N/D con la evidencia disponible.</p>}
      <h3 className="font-medium">Unidades documentadas por producto y unidad histórica</h3>
      <p className="text-sm text-muted-foreground">Cada grupo se conserva por separado; no se convierten ni suman unidades incompatibles.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {units.groups.map((group, index) => {
          const matches = labels.filter(label => label.productId === group.productId && label.unitId === group.unitId);
          const label = matches.length === 1 ? matches[0] : null;
          return (
            <section key={JSON.stringify([group.productId, group.unitId])} aria-label={'Grupo histórico ' + (index + 1)} className={card}>
              <h4 className="font-medium">Grupo histórico {index + 1}</h4>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                <Value label="Producto" value={label?.productLabel.trim() || null} />
                <Value label="Unidad histórica" value={label?.unitLabel.trim() || null} />
                <Value label="Ventas" value={group.soldUnits} /><Value label="Devoluciones" value={group.returnedUnits} />
                <Value label="Neto de unidades" value={group.netUnits} />
              </dl>
            </section>
          );
        })}
      </div>
      {!units.groups.length && <p className="text-sm text-muted-foreground">Grupos históricos: N/D con la evidencia disponible.</p>}
    </section>
  );
}
