import { resolveCurrentDocumentMoneyFx, type CurrentDocumentFxTx } from './temporal-current-document-fx';
import { appendCurrentMoneySnapshot, type MoneySnapshotTx } from './temporal-money-snapshot-repository';
import type { OriginalSnapshotInput } from './temporal-original-snapshot';

/** Fresh documentary capture inside the ordinary writer transaction.
 * Missing FX remains N/D; actual persistence failure is not swallowed.
 */
export async function captureCurrentMoneySnapshot(
  tx: MoneySnapshotTx & CurrentDocumentFxTx, input: OriginalSnapshotInput,
) {
  const { functionalCurrency, rate } = await resolveCurrentDocumentMoneyFx(tx, input);
  return appendCurrentMoneySnapshot(tx, input, functionalCurrency, rate);
}
