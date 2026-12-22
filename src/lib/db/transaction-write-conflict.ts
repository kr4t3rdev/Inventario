function isAdapterWriteConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error) || error.name !== 'DriverAdapterError' ||
      !('cause' in error) || typeof error.cause !== 'object' || error.cause === null) return false;
  const cause = error.cause;
  return 'kind' in cause && cause.kind === 'TransactionWriteConflict' &&
    'originalCode' in cause && (cause.originalCode === '40001' || cause.originalCode === '40P01');
}

/** Prisma 7 puede entregar el conflicto desde el COMMIT o envolver SQL etiquetado en P2010. */
export function isTransactionWriteConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === 'P2034') return true;
  if ('code' in error && error.code === 'P2010' && 'meta' in error &&
      typeof error.meta === 'object' && error.meta !== null) {
    const meta = error.meta;
    return ('code' in meta && (meta.code === '40001' || meta.code === '40P01')) ||
      ('driverAdapterError' in meta && isAdapterWriteConflict(meta.driverAdapterError));
  }
  return isAdapterWriteConflict(error);
}
