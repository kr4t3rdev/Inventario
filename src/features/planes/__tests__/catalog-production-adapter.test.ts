import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { query, end, Pool } = vi.hoisted(() => {
  const query = vi.fn();
  const end = vi.fn();
  return { query, end, Pool: vi.fn(function () { return { query, end }; }) };
});
vi.mock('pg', () => ({ default: { Pool } }));
import { getCanonicalPlanFeatures, main } from '../../../../scripts/ops/sync-plan-features-production';

const original = { ...getCanonicalPlanFeatures().Profesional, 'crm-cdp': false, legacy: { n: 1 } };
const row = { planId: 'fixture', nombre: 'Profesional', features: original };

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset();
  vi.stubEnv('DATABASE_URL', 'postgresql://test:test@127.0.0.1:1/tcp_test_catalog');
  query.mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rowCount: 1 });
});
afterEach(() => vi.unstubAllEnvs());

it('lee el catálogo sin escribir por defecto', async () => {
  await main([]);
  expect(query).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
});

it('requiere --apply y usa CAS con JSON previo, conservando extras', async () => {
  await main(['--apply']);
  const [sql, params] = query.mock.calls[1];
  expect(sql).toContain('AND features = $4::jsonb');
  expect(params).toEqual([
    JSON.stringify({ ...original, ...getCanonicalPlanFeatures().Profesional }),
    row.planId, row.nombre, JSON.stringify(original),
  ]);
});

it('rechaza parámetros inválidos antes de abrir el pool', async () => {
  await expect(main(['--unknown'])).rejects.toThrow();
  expect(Pool).not.toHaveBeenCalled();
});
