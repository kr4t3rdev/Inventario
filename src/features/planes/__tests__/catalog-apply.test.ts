import { expect, it, vi } from 'vitest';
import { applyRequested, runCatalogSync, type CatalogRow } from '@/features/planes/catalog-apply';

import type { StoredFeatures } from '@/features/planes/catalog-sync';

const catalog = { Profesional: { 'crm-cdp': true } };
const row: CatalogRow = { planId: '1', nombre: 'Profesional', features: { 'crm-cdp': false, other: 'x' } };

it('requiere --apply explícito y rechaza argumentos ambiguos', () => {
  expect(applyRequested([])).toBe(false);
  expect(applyRequested(['--dry-run'])).toBe(false);
  expect(applyRequested(['--apply'])).toBe(true);
  expect(() => applyRequested(['--apply', '--dry-run'])).toThrow();
  expect(() => applyRequested(['--unknown'])).toThrow();
});

it('planifica sin escribir por defecto y conserva los extras en una aplicación explícita', async () => {
  let rows = [row, { planId: '2', nombre: 'Legacy', features: null }];
  const replace = vi.fn(async (_row: CatalogRow, features: StoredFeatures) => {
    rows = [{ ...row, features }, rows[1]];
    return true;
  });
  const port = { list: async () => rows, replace };
  const dry = await runCatalogSync(port, catalog);
  expect(dry.actions).toHaveLength(1);
  expect(dry.applied).toBe(0);
  expect(replace).not.toHaveBeenCalled();
  expect((await runCatalogSync(port, catalog, true)).applied).toBe(1);
  expect(replace).toHaveBeenCalledWith(row, { 'crm-cdp': true, other: 'x' });
  expect((await runCatalogSync(port, catalog, true)).actions).toEqual([]);
  expect(replace).toHaveBeenCalledTimes(1);
});

it('rechaza una escritura concurrente en lugar de sobrescribir el cambio', async () => {
  const port = { list: async () => [row], replace: vi.fn(async () => false) };
  await expect(runCatalogSync(port, catalog, true)).rejects.toThrow(/concurrente/i);
});

it('rechaza un mapa canónico inválido antes de cualquier escritura', async () => {
  const port = {
    list: async () => [row, { ...row, planId: '3', features: null }],
    replace: vi.fn(async () => true),
  };
  await expect(runCatalogSync(port, catalog, true)).rejects.toThrow();
  expect(port.replace).not.toHaveBeenCalled();
});
