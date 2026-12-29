/**
 * Pure, non-operational readiness contract for database connectivity only.
 * A future caller must provide evidence from a reviewed, bounded probe.
 * This function performs no I/O, establishes no connectivity, and is not
 * connected to a route or to deployment checks.
 */
export function buildReadinessReport(databaseEvidence?: unknown) {
  const database = databaseEvidence === 'confirmed' || databaseEvidence === 'unavailable'
    ? databaseEvidence
    : 'not_checked';
  const ready = database === 'confirmed';

  return {
    httpStatus: ready ? 200 : 503,
    body: {
      check: 'readiness',
      scope: 'database-connectivity',
      status: ready ? 'ready' : 'not_ready',
      database,
      checks: {
        authentication: 'not_checked',
        jobs: 'not_checked',
        backups: 'not_checked',
        externalServices: 'not_checked',
      },
    },
  } as const;
}
