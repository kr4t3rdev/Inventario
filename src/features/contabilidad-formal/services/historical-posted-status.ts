/** A reversed original remains part of the historical ledger alongside its counter-entry. */
export const historicalPostedStatus = [
  { estado: 'CONTABILIZADO' as const },
  { estado: 'ANULADO' as const, revertidoPorId: { not: null } },
];
