import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { tieneLicenciaWebhook } from '../services/webhook-licencia';

const ahora = new Date('2026-12-14T08:00:00Z');
const licencia = { tenantId: 't1', isDemo: false, isAdminTest: false, features: {},
  featureOverrides: {}, plan: { features: { 'automatizacion-webhooks': true } } };
const findFirst = vi.fn();
const db = { tenantLicense: { findFirst } } as unknown as Prisma.TransactionClient;
const consultar = () => runWithTenantContext('t1', () => tieneLicenciaWebhook(db, 't1', ahora));
beforeEach(() => { vi.resetAllMocks(); findFirst.mockResolvedValue(licencia); });
it('requiere licencia vigente canónica del tenant y feature específica de webhooks', async () => {
  expect(await consultar()).toBe(true);
  expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenantId: 't1', activa: true, inicio: { lte: ahora }, expiracion: { gt: ahora } },
    orderBy: [{ inicio: 'desc' }, { tenantLicenseId: 'desc' }],
  }));
});
it.each([null, { ...licencia, isDemo: true }, { ...licencia, isAdminTest: true },
  { ...licencia, featureOverrides: { 'automatizacion-webhooks': false } },
  { ...licencia, plan: { features: { 'automatizacion-triggers': true } } },
  { ...licencia, tenantId: 'ajeno' }])('sin derecho externo %j', async l => {
    findFirst.mockResolvedValue(l);
    expect(await consultar()).toBe(false);
  });
it('no lee licencia de otro tenant aunque se conozca el ID', async () => {
  await expect(runWithTenantContext('ajeno', () => tieneLicenciaWebhook(db, 't1', ahora))).rejects.toThrow();
  expect(findFirst).not.toHaveBeenCalled();
});
