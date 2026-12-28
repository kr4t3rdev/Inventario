import { describe, expect, it } from 'vitest';

import { buildReadinessReport } from './readiness-contract';

const scope = {
  check: 'readiness',
  scope: 'database-connectivity',
  checks: {
    authentication: 'not_checked',
    jobs: 'not_checked',
    backups: 'not_checked',
    externalServices: 'not_checked',
  },
};

describe('readiness contract (synthetic evidence only)', () => {
  it('reports ready only for confirmed database connectivity', () => {
    expect(buildReadinessReport('confirmed')).toEqual({
      httpStatus: 200,
      body: { ...scope, status: 'ready', database: 'confirmed' },
    });
  });

  it('reports unavailable without reporting internal details', () => {
    expect(buildReadinessReport('unavailable')).toEqual({
      httpStatus: 503,
      body: { ...scope, status: 'not_ready', database: 'unavailable' },
    });
  });

  it.each([undefined, null, 'not_checked', 'ready', { detail: 'synthetic' }])(
    'fails closed for missing or unsupported evidence: %s',
    evidence => {
      expect(buildReadinessReport(evidence)).toEqual({
        httpStatus: 503,
        body: { ...scope, status: 'not_ready', database: 'not_checked' },
      });
    },
  );
});
