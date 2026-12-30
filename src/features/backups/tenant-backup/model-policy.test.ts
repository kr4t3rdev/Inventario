import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  getModelPolicy,
  inspectPolicyCoverage,
  inspectBusinessManifestCoverage,
  findUnsupportedRestoreCycles,
  matchesDeclaredChildOwnerPath,
  TENANT_BACKUP_BUSINESS_MANIFEST,
  type TenantBackupModelPolicy,
} from './model-policy';

const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
const schemaModelNames = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]);

describe('tenant backup model policy contract', () => {
  it('classifies every current schema model exactly once and rejects unknown additions', () => {
    expect(schemaModelNames).toHaveLength(212);
    for (const model of ['Account', 'Session', 'Verification']) {
      expect(getModelPolicy(model)?.kind).toBe('excluded');
    }
    expect(getModelPolicy('AperturaPeriodoSolicitud')?.kind).toBe('tenant-direct');
    const coverage = inspectPolicyCoverage(schemaModelNames.map((name) => ({ name })));

    expect(coverage.unknownModels).toEqual([]);
    expect(coverage.unregisteredModels).toEqual([]);
    expect(coverage.duplicatePolicies).toEqual([]);
    const classificationCounts = schemaModelNames.reduce<Record<string, number>>((counts, name) => {
      const kind = getModelPolicy(name)?.kind ?? 'unknown';
      counts[kind] = (counts[kind] ?? 0) + 1;
      return counts;
    }, {});
    expect(classificationCounts).toEqual({
      'tenant-direct': 139,
      'tenant-child': 17,
      excluded: 45,
      'reference-only': 11,
    });
    expect(inspectPolicyCoverage(schemaModelNames.slice(1).map((name) => ({ name })))
      .unregisteredModels).toContain(schemaModelNames[0]);
    expect(inspectPolicyCoverage([
      ...schemaModelNames.map((name) => ({ name })),
      { name: 'UnreviewedFutureModel' },
    ]).unknownModels)
      .toEqual(['UnreviewedFutureModel']);
  });

  it('classifies temporal money snapshots as protected documentary evidence without enabling export or restore', () => {
    const policy = getModelPolicy('TemporalDocumentMoneySnapshot');
    expect(policy).toMatchObject({
      kind: 'tenant-direct', ownerPath: 'tenantId', protectedEvidenceCandidate: true,
    });
    expect(policy?.rationale).toContain('retention');
    expect(policy?.rationale).toContain('export and restore remain gated');
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(
      ({ model }) => model === 'TemporalDocumentMoneySnapshot',
    )).toBe(false);
  });

  it('classifies pending-order evidence as protected without enabling tenant export or restore', () => {
    const policy = getModelPolicy('TemporalOrderMoneyEvidence');
    expect(policy).toMatchObject({ kind: 'tenant-direct', ownerPath: 'tenantId', protectedEvidenceCandidate: true });
    expect(policy?.rationale).toContain('export and restore remain gated');
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(({ model }) => model === 'TemporalOrderMoneyEvidence')).toBe(false);
  });

  it('requires idempotency receipts in the tenant backup policy without enabling export or restore', () => {
    expect(getModelPolicy('RestockIdempotencia')).toMatchObject({
      kind: 'tenant-direct', ownerPath: 'tenantId', protectedEvidenceCandidate: true,
    });
    const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find(({ model }) => model === 'RestockIdempotencia');
    expect(entry?.disposition).toBe('candidate');
    expect(entry?.rationale).toContain('same-tenant');
    expect(entry?.productImpact).toContain('duplicate');
    expect(entry?.productImpact).toContain('not yet approved');
  });

  it('excludes retained loyalty events until replay and restore policy is approved', () => {
    const policy = getModelPolicy('EventoLealtadOutbox');
    expect(policy).toMatchObject({ kind: 'excluded', ownerPath: 'none; excluded' });
    expect(policy?.rationale).toContain('replay');
    expect(getModelPolicy('DestinoWebhookCrm')?.kind).toBe('excluded');
    expect(getModelPolicy('EntregaWebhookCrm')?.kind).toBe('excluded');
    expect(getModelPolicy('AnalyticsCronCursor')?.kind).toBe('excluded');
    expect(getModelPolicy('AnalyticsCronEjecucion')?.kind).toBe('excluded');
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(({ model }) => model === 'EventoLealtadOutbox'))
      .toBe(false);
  });

  it('keeps the product sync journal and cursor tenant-scoped backup candidates', () => {
    for (const model of ['MobileProductSyncChange', 'MobileProductSyncCursor']) {
      const policy = getModelPolicy(model);

      expect(policy?.kind, model).toBe('tenant-direct');
      expect(policy?.ownerPath, model).toContain('tenantId');
      expect(policy?.rationale, model).toContain('product and stock');
    }
  });

  it('keeps each expected business model in the independent manifest with explicit disposition', () => {
    expect(TENANT_BACKUP_BUSINESS_MANIFEST).toHaveLength(132);
    expect(new Set(TENANT_BACKUP_BUSINESS_MANIFEST.map((entry) => entry.model)).size).toBe(132);
    for (const entry of TENANT_BACKUP_BUSINESS_MANIFEST) {
      const policy = getModelPolicy(entry.model);
      expect(policy, entry.model).toBeDefined();
      expect(entry.rationale.trim().length, entry.model).toBeGreaterThan(0);
      expect(entry.productImpact.trim().length, entry.model).toBeGreaterThan(0);
      expect(['tenant-direct', 'tenant-child']).toContain(policy?.kind);
      expect(entry.disposition).toBe('candidate');
    }
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(
      ({ model }) => model === 'AperturaPeriodoSolicitud',
    )).toBe(true);
    expect(getModelPolicy('InicializacionContable')?.kind).toBe('tenant-direct');
    expect(getModelPolicy('InicializacionContable')?.protectedEvidenceCandidate).toBe(true);
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(
      ({ model }) => model === 'InicializacionContable',
    )).toBe(true);
  });

  it('rejects an all-excluded policy for business models and denies unknown model lookups', () => {
    const excludedPolicies = TENANT_BACKUP_BUSINESS_MANIFEST.map((entry) => ({
      model: entry.model,
      kind: 'excluded' as const,
      ownerPath: 'none; excluded',
      rationale: 'Test fixture forces an invalid blanket exclusion.',
      protectedEvidenceCandidate: false,
    }));

    expect(inspectBusinessManifestCoverage(TENANT_BACKUP_BUSINESS_MANIFEST, excludedPolicies)
      .ineligibleBusinessModels).toHaveLength(132);
    expect(inspectBusinessManifestCoverage(TENANT_BACKUP_BUSINESS_MANIFEST, [])
      .missingBusinessModels).toHaveLength(132);
    expect(getModelPolicy('UnreviewedFutureModel')).toBeUndefined();
  });

  it('keeps custom contract type rows tenant-scoped without attributing legacy NULL ownership', () => {
    const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find(({ model }) => model === 'TipoContratoCustom');
    const policy = getModelPolicy('TipoContratoCustom');

    expect(entry?.disposition).toBe('candidate');
    expect(policy?.kind).toBe('tenant-direct');
    expect(policy?.ownerPath).toContain('exclude legacy NULL rows');
  });

  it('records unit conversions as tenant-owned backup candidates without enabling restore', () => {
    const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find(({ model }) => model === 'UnidadConversion');
    const policy = getModelPolicy('UnidadConversion');

    expect(entry?.disposition).toBe('candidate');
    expect(entry?.rationale).toContain('UnidadConversion');
    expect(entry?.rationale).toContain('only after relation and field validation');
    expect(entry?.productImpact).toContain('restore');
    expect(policy?.kind).toBe('tenant-direct');
    expect(policy?.ownerPath).toContain('tenantId');
    expect(policy?.rationale).toContain('tenantId');
    expect(policy?.rationale).toContain('Producto');
    expect(policy?.rationale).toContain('Unidad');
  });

  it('registers invoice-to-receipt allocations as tenant-owned business data with FIFO/FX provenance', () => {
    const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find(
      ({ model }) => model === 'PurchaseReceiptInvoiceAllocation',
    );
    const policy = getModelPolicy('PurchaseReceiptInvoiceAllocation');

    expect(entry?.disposition).toBe('candidate');
    expect(entry?.rationale).toContain('PurchaseReceiptInvoiceAllocation');
    expect(entry?.rationale).toContain('FIFO');
    expect(entry?.productImpact).toContain('restore');
    expect(policy?.kind).toBe('tenant-direct');
    expect(policy?.ownerPath).toContain('CompraDocumentoItem');
    expect(policy?.ownerPath).toContain('RecepcionItem');
    expect(policy?.protectedEvidenceCandidate).toBe(true);
  });

  it('registers lots and warehouse locations as tenant-owned business data', () => {
    for (const model of ['Lote', 'Ubicacion']) {
      const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find((item) => item.model === model);
      const policy = getModelPolicy(model);

      expect(entry?.disposition).toBe('candidate');
      expect(entry?.rationale.trim()).not.toBe('');
      expect(entry?.productImpact.trim()).not.toBe('');
      expect(policy?.kind).toBe('tenant-direct');
      expect(policy?.ownerPath).toContain('tenantId');
    }
  });

  it('registers variant templates as tenant-owned business data without enabling restore', () => {
    const entry = TENANT_BACKUP_BUSINESS_MANIFEST.find(
      (item) => item.model === 'ProductoPlantilla',
    );
    const policy = getModelPolicy('ProductoPlantilla');

    expect(entry?.disposition).toBe('candidate');
    expect(entry?.rationale).toContain('non-sellable variant definitions');
    expect(policy?.kind).toBe('tenant-direct');
    expect(policy?.ownerPath).toContain('tenantId');
  });

  it('classifies contract configuration as business data and records complete child paths', () => {
    expect(getModelPolicy('ConfiguracionContratos')?.kind).toBe('tenant-direct');
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.some(
      ({ model }) => model === 'ConfiguracionContratos',
    )).toBe(true);
    expect(getModelPolicy('OfertaItem')?.ownerPath).toBe(
      'Oferta.tenantId AND optional Producto.tenantId AND optional Servicios.tenantId',
    );
    expect(getModelPolicy('DevolucionVentaItem')?.ownerPath).toBe(
      'DevolucionVenta.tenantId AND DevolucionVenta.ventaId -> Venta.tenantId AND DevolucionVenta.ventaId === ventaItem.ventaId AND ventaItem.venta.tenantId AND ventaItem.producto.tenantId AND productoId === ventaItem.productoId',
    );
  });

  it('keeps global references read-only and protected evidence explicitly marked', () => {
    expect(getModelPolicy('ReferralPerkCatalog')?.kind).toBe('reference-only');
    expect(getModelPolicy('StockMoveLine')?.protectedEvidenceCandidate).toBe(true);
    expect(getModelPolicy('FinancialAuxiliaryCheckpoint')?.protectedEvidenceCandidate).toBe(true);
    expect(getModelPolicy('AperturaPeriodoSolicitud')?.protectedEvidenceCandidate).toBe(true);
  });

  it('requires an explicit owner path for child-owned models', () => {
    const children = schemaModelNames
      .map((name) => getModelPolicy(name))
      .filter(
        (policy): policy is TenantBackupModelPolicy => policy?.kind === 'tenant-child',
      );

    expect(children.length).toBeGreaterThan(0);
    for (const policy of children) {
      expect(policy.ownerPath.trim().length, policy.model).toBeGreaterThan(0);
    }
    expect(matchesDeclaredChildOwnerPath('VentaItem', 'Venta.tenantId AND Producto.tenantId'))
      .toBe(true);
    expect(matchesDeclaredChildOwnerPath('VentaItem', 'Producto.tenantId')).toBe(false);
    expect(matchesDeclaredChildOwnerPath('Unidad', 'tenantId')).toBe(false);
  });

  it('keeps company identity as a tenant candidate, not an independent restore scope', () => {
    expect(getModelPolicy('MiEmpresa')).toMatchObject({ kind: 'tenant-direct', ownerPath: 'tenantId' });
    expect(TENANT_BACKUP_BUSINESS_MANIFEST.find(({ model }) => model === 'MiEmpresa'))
      .toMatchObject({ disposition: 'candidate' });
    expect(getModelPolicy('Tenant')?.kind).toBe('reference-only');
    expect(getModelPolicy('User')?.kind).toBe('reference-only');
    expect(getModelPolicy('TenantMembership')?.kind).toBe('excluded');
    expect(findUnsupportedRestoreCycles(['MiEmpresa'])).toContainEqual(['CuentaBancaria', 'MiEmpresa']);
  });

  it('fails closed when selected models intersect an unsupported relation cycle', () => {
    expect(findUnsupportedRestoreCycles(['OrdenReparacion'])).toContainEqual([
      'OrdenReparacion', 'Venta',
    ]);
    expect(findUnsupportedRestoreCycles(['Unidad'])).toEqual([]);
  });
});
