/** Prisma 7 puede entregar el conflicto desde el COMMIT sin envolverlo en P2034. */
export function isTransactionWriteConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === 'P2034') return true;
  if (!('name' in error) || error.name !== 'DriverAdapterError' ||
      !('cause' in error) || typeof error.cause !== 'object' || error.cause === null) return false;
  const cause = error.cause;
  return 'kind' in cause && cause.kind === 'TransactionWriteConflict' &&
    'originalCode' in cause && (cause.originalCode === '40001' || cause.originalCode === '40P01');
}
