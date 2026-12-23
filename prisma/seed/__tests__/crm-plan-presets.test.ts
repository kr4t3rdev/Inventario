import { expect, it, vi } from 'vitest';
import { CRM_FEATURE_KEYS } from '@/features/planes/feature-registry';

const client = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/create-prisma-client', () => ({ createPrismaClient: client }));

it('imports presets without instantiating Prisma', async () => {
  await import('../plans-seed');
  expect(client).not.toHaveBeenCalled();
});

it('declares every CRM key as a boolean in the three plans', async () => {
  const { PLAN_BASICO_FEATURES, PLAN_PROFESIONAL_FEATURES, PLAN_EMPRESARIAL_FEATURES } =
    await import('../plans-seed');
  for (const plan of [PLAN_BASICO_FEATURES, PLAN_PROFESIONAL_FEATURES, PLAN_EMPRESARIAL_FEATURES]) {
    for (const key of CRM_FEATURE_KEYS) expect(typeof plan[key], key).toBe('boolean');
  }
  expect(PLAN_BASICO_FEATURES['cliente-retencion']).toBe(false);
  expect(PLAN_PROFESIONAL_FEATURES['cliente-retencion']).toBe(false);
  expect(PLAN_EMPRESARIAL_FEATURES['cliente-retencion']).toBe(true);
});
