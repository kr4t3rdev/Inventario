import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import type { TemporalCalendarRange } from './temporal-calendar-report';
import type { TemporalProductFact } from './temporal-product-facts';
import { buildTemporalCivilWindow } from './temporal-civil-window';
import { readTemporalProductFacts } from './temporal-product-reader';
import { readObservedShiftIntervals } from './temporal-shift-reader';
import { readSaleDocumentaryUnits } from './temporal-sale-unit-reader';
import { readReturnDocumentaryUnits } from './temporal-return-unit-reader';
import { readReturnDocumentaryAmounts } from './temporal-return-amount-reader';
import { assembleCivilProductReport } from './temporal-civil-product-report';
import { assembleCivilObservedShiftReport } from './temporal-civil-shift-report';
import { assembleSelectedUnitReport } from './temporal-unit-report';
import { assembleAccreditedMoneyReport } from './temporal-accredited-money-report';
import { readSelectedMoneySnapshots } from './temporal-money-snapshot-reader';
import { summarizeObservedDaySales } from './temporal-observed-day-average';
import { buildTemporalDocumentSummary } from './temporal-document-summary';
import { parseTemporalReportRequest } from './temporal-report-request';

export type TemporalDocumentServiceDb = Pick<PrismaClient, '$transaction'>;
type CivilRequest = Pick<TemporalCalendarRange, 'start' | 'endExclusive'>;

async function readTemporalSnapshot<T>(
  db: TemporalDocumentServiceDb, tenantId: string, request: Readonly<CivilRequest>,
  project: (tx: Prisma.TransactionClient, selected: TemporalProductFact[]) => Promise<T>,
) {
  return db.$transaction(async (tx) => {
    const tenant = await tx.tenant.findUnique({
      where: { tenantId }, select: { contabilidadTimezone: true },
    });
    if (!tenant) throw new Error('Zona contable del tenant no disponible');
    const range = {
      start: request.start, endExclusive: request.endExclusive,
      timeZone: tenant.contabilidadTimezone,
    };
    const window = buildTemporalCivilWindow(range);
    const [products, shifts] = await Promise.all([
      readTemporalProductFacts(tx, tenantId, window.queryRange),
      readObservedShiftIntervals(tx, tenantId, window.queryRange),
    ]);
    const selected = products.facts.filter(({ at }) => window.containsInstant(at));
    const projected = await project(tx, selected);
    return { range, products, shifts, selected, projected };
  }, { isolationLevel: 'RepeatableRead' });
}

function composeDocuments(snapshot: Pick<Awaited<ReturnType<typeof readTemporalSnapshot>>, 'range' | 'products' | 'shifts'>) {
  const { range, products, shifts } = snapshot;
  return {
    range,
    documents: assembleCivilProductReport(products, range),
    observedShifts: assembleCivilObservedShiftReport(shifts, range),
  };
}

/** Read-only documentary calendars. Caller supplies authorized tenant scope. */
export async function readTemporalDocumentReport(
  db: TemporalDocumentServiceDb, tenantId: string, request: Readonly<CivilRequest>,
) {
  return composeDocuments(await readTemporalSnapshot(db, tenantId, request, async () => null));
}

/** Read evidence for the exact same selected civil documents within one
 * RepeatableRead snapshot, then compose without mutating any data.
 * Unaccredited monetary and period coverage remain explicitly unknown.
 */
export async function readTemporalMetricsReport(
  db: TemporalDocumentServiceDb, tenantId: string, request: Readonly<CivilRequest>,
) {
  const snapshot = await readTemporalSnapshot(db, tenantId, request, async (tx, selected) => {
    const [sales, returns, amounts, moneySnapshots] = await Promise.all([
      readSaleDocumentaryUnits(tx, tenantId, selected),
      readReturnDocumentaryUnits(tx, tenantId, selected),
      readReturnDocumentaryAmounts(tx, tenantId, selected),
      readSelectedMoneySnapshots(tx, tenantId, selected),
    ]);
    return { sales, returns, amounts, moneySnapshots };
  });
  const { selected, shifts, range, projected } = snapshot;
  return {
    ...composeDocuments(snapshot),
    units: assembleSelectedUnitReport(projected.sales, projected.returns),
    money: assembleAccreditedMoneyReport(selected, projected.moneySnapshots, projected.amounts, {
      undatedSaleDocumentsTenantWide: snapshot.products.undatedSaleDocumentsTenantWide,
      unresolvedEnvelopeFacts: snapshot.products.unresolved.length,
    }),
    observedDaySales: summarizeObservedDaySales(selected, shifts, range),
  };
}


/** Read the documentary summary only, for an already established report context.
 * Documentary dates and monetary values share one consistent read snapshot.
 */
export async function readTemporalDocumentSummary(
  db: TemporalDocumentServiceDb, tenantId: string, request: Readonly<CivilRequest>,
) {
  const civil = parseTemporalReportRequest(request);
  return db.$transaction(async (tx) => {
    const tenant = await tx.tenant.findUnique({
      where: { tenantId }, select: { contabilidadTimezone: true },
    });
    if (!tenant) throw new Error('Zona contable del tenant no disponible');
    const range = { ...civil, timeZone: tenant.contabilidadTimezone };
    const window = buildTemporalCivilWindow(range);
    const products = await readTemporalProductFacts(tx, tenantId, window.queryRange);
    const selected = products.facts.filter(({ at }) => window.containsInstant(at));
    const [amounts, snapshots] = await Promise.all([
      readReturnDocumentaryAmounts(tx, tenantId, selected),
      readSelectedMoneySnapshots(tx, tenantId, selected),
    ]);
    return buildTemporalDocumentSummary({
      range,
      documents: assembleCivilProductReport(products, range),
      money: assembleAccreditedMoneyReport(selected, snapshots, amounts),
    });
  }, { isolationLevel: 'RepeatableRead' });
}
