/**
 * @description Explicit model-level classification for the future tenant-backup policy.
 * This registry is not an export allowlist; field, relation, restore-order and FK-cycle policies
 * remain separately gated before any backup wiring is permitted.
 */

export type TenantBackupPolicyKind =
  | 'tenant-direct'
  | 'tenant-child'
  | 'reference-only'
  | 'excluded';

export interface TenantBackupModelPolicy {
  model: string;
  kind: TenantBackupPolicyKind;
  ownerPath: string;
  rationale: string;
  protectedEvidenceCandidate: boolean;
}

export interface TenantBackupBusinessManifestEntry {
  model: string;
  disposition: 'candidate';
  rationale: string;
  productImpact: string;
}

const DIRECT_TENANT_MODELS = [
  'Categoria', 'Unidad', 'Vendor', 'InyeccionCapital',
  'PagoDeuda', 'Cliente', 'MiEmpresa', 'Almacen',
  'PuntoDeVenta', 'TurnoPuntoVenta', 'ArqueoCaja', 'Producto', 'ProductoPlantilla', 'UnidadConversion', 'Lote',
  'MobileProductSyncCursor', 'MobileProductSyncChange',
  'StockUbicacion', 'StockUbicacionDetalle', 'AjusteInventario', 'ConteoInventario', 'ConteoLinea',
  'StockMoveLine', 'Venta', 'Merma', 'Transferencia',
  'Empleado', 'Pagosalario', 'CierreContable', 'GastoCompra',
  'CompraProducto', 'RestockIdempotencia', 'CompraDocumento', 'CompraDocumentoItem', 'OrdenCompra',
  'DevolucionCompra', 'DevolucionCompraItem',
  'ProveedorProducto',
  'OrdenCompraItem', 'Recepcion', 'RecepcionItem', 'ReglaReabastecimiento', 'ReglaPutaway',
  'PurchaseAllocation', 'PurchaseReceiptInvoiceAllocation',
  'Servicios', 'VentaServicios', 'CompraServicio',
  'GastoConcepto', 'GastoElemento', 'GastosDE', 'TenantAccountingPolicy',
  'GastoRecurrente',
  'NominaConfig',
  'FinancialAuxiliaryCheckpoint', 'FxEvidence', 'TemporalDocumentMoneySnapshot', 'TemporalOrderMoneyEvidence', 'TransaccionMoneda', 'CuentaBancaria',
  'TipoPago', 'ReconciliacionVenta', 'ReconciliacionServicio', 'ReconciliacionGasto', 'Ubicacion',
  'AjusteBancario', 'TransferenciaBancaria', 'CobroNota', 'Contrato',
  'ExpedienteRecuperacionBancaria', 'EventoRecuperacionBancaria',
  'Factura', 'SerieFacturacion', 'Oferta', 'CuentaPorCobrar',
  'CuentaPorPagar', 'DeudaCash', 'PrestamoCash', 'PagoCuentaPorPagar',
  'EquipoReparacion', 'PiezaReparacion', 'OrdenReparacion', 'OrdenReparacionEquipo',
  'OrdenReparacionItem', 'OrdenReparacionMaterial', 'DefectacionCatalogo', 'OrdenProduccion',
  'OrdenProduccionHistorial', 'Receta', 'RecetaIngrediente', 'ValeSalida',
  'ValeSalidaItem', 'ListaPrecio', 'Anticipo', 'DevolucionVenta',
  'FiscalDocument', 'FiscalEmisionEvent', 'PeriodoContable', 'CuentaContable',
  'Diario', 'CashPaymentInterestAllocation', 'Asiento', 'AsientoLinea',
  'CheckpointContableFormal',
  'CuentaRolTenant', 'SnapshotPeriodo', 'AperturaPeriodo', 'AperturaPeriodoSolicitud', 'InicializacionContable',
  'InventarioInicialFuente', 'SaldoSnapshot',
  'AuditoriaPeriodo', 'AuditoriaEscrituraBancaria', 'AuditoriaEscrituraInventario',
  'AuditoriaMovimientoInventario', 'EvidenciaReversoBancario',
  'Review', 'ReviewPrompt', 'TipoContratoCustom',
  'ConfiguracionContratos',
  // CRM y Fidelización
  'BasketAnalysis', 'ClienteAnalytics', 'ClienteDuplicado', 'ClienteLealtad',
  'ClienteSegmento', 'CohorteAnalytics', 'Cupon', 'CuponABTest', 'CuponUso', 'CuponCashbackLinea',
  'HistorialPuntos', 'MisionLealtad', 'ProgramaLealtad', 'ProgresoMision',
  'ReferidoLealtad', 'SegmentoCliente', 'TriggerAutomatizacion',
  'TriggerEjecucion', 'WebhookLealtad',
] as const;
const REFERENCE_ONLY_MODELS = [
  'Tenant', 'User', 'Plan', 'ReferralPerkCatalog',
  'Moneda', 'CatalogoReparacionConfig', 'TasaCambio', 'ConfiguracionSistema',
  'VendorCodeSequence', 'PlantillaAsiento', 'CapturaInicialAuditoriaInventario',
] as const;
const EXCLUDED_MODELS = [
  'TenantMembership', 'TenantRole', 'TenantLicense', 'CloudinaryAsset',
  'AffiliateProfile', 'AffiliateReferral', 'AffiliateCommissionLedger', 'AffiliateCreditBalance',
  'SalesAgentProfile', 'SalesAgentReferral', 'SalesAgentCommissionLedger', 'TenantLicensePayment',
  'SalesAgentBalance', 'SalesAgentPayout', 'AffiliatePerkGrant', 'ReferralPerkRequest',
  'Notification', 'SalesAgentEmailDelivery', 'UserActivityLog', 'UserSession',
  'Account', 'Session', 'Verification',
  'PeriodoContableVersion',
  'AccountingPolicyRolloutRun', 'AccountingPolicyRolloutEntry', 'AccountingPolicyTenantApproval', 'AlertHistory',
  'AuditLog', 'ReportHistory', 'ScheduledReport', 'ScenarioSimulation',
  'ProductoCostSheetTemplate', 'ReplayPreflight', 'ReplayApproval', 'ReplayRun',
  'ShadowPosteoOutbox', 'EventoLealtadOutbox', 'DestinoWebhookCrm', 'EntregaWebhookCrm', 'AnalyticsCronCursor', 'AnalyticsCronEjecucion', 'BackupLog', 'BackupPlan', 'PeriodoCache',
] as const;
const BUSINESS_MODEL_NAMES = [
  'Categoria', 'Unidad', 'UnidadConversion', 'Vendor', 'InyeccionCapital',
  'PagoDeuda', 'Cliente', 'MiEmpresa', 'Almacen',
  'NominaConfig',
  'PuntoDeVenta', 'TurnoPuntoVenta', 'ArqueoCaja', 'Producto', 'ProductoPlantilla',
  'StockUbicacion', 'StockUbicacionDetalle', 'AjusteInventario', 'ConteoInventario', 'ConteoLinea',
  'StockMoveLine', 'Venta', 'VentaItem', 'Merma', 'Lote', 'Ubicacion',
  'Transferencia', 'Attendance', 'EmployeeWorkSchedule', 'VacationRequest',
  'VacationAccrual', 'Empleado', 'Pagosalario', 'CierreContable',
  'GastoCompra', 'CompraProducto', 'RestockIdempotencia', 'CompraDocumento', 'CompraDocumentoItem',
  'DevolucionCompra', 'DevolucionCompraItem',
  'ProveedorProducto',
  'OrdenCompra', 'OrdenCompraItem', 'Recepcion', 'RecepcionItem',
  'ReglaReabastecimiento', 'ReglaPutaway', 'PurchaseAllocation',
  'PurchaseReceiptInvoiceAllocation', 'Servicios', 'VentaServicios',
  'CompraServicio', 'GastoConcepto', 'GastoElemento', 'GastosDE',
  'GastoRecurrente',
  'TenantAccountingPolicy', 'FinancialAuxiliaryCheckpoint', 'FxEvidence', 'TransaccionMoneda',
  'CuentaBancaria', 'TipoPago', 'ReconciliacionVenta', 'ReconciliacionServicio',
  'ExpedienteRecuperacionBancaria', 'EventoRecuperacionBancaria',
  'ReconciliacionGasto', 'AjusteBancario', 'TransferenciaBancaria', 'CobroNota',
  'ConfiguracionContratos', 'Contrato', 'ContratoVersion', 'ContratoFirma', 'ContratoAprobacion',
  'ContratoArchivo', 'ContratoAlerta', 'Factura', 'SerieFacturacion',
  'Oferta', 'OfertaItem', 'CuentaPorCobrar', 'CuentaPorPagar',
  'DeudaCash', 'PrestamoCash', 'PagoCuentaPorPagar', 'EquipoReparacion',
  'PiezaReparacion', 'OrdenReparacion', 'ReciboOrdenReparacion', 'OrdenReparacionEquipo',
  'OrdenReparacionItem', 'OrdenReparacionMaterial', 'DefectacionCatalogo', 'OrdenProduccion',
  'OrdenProduccionHistorial', 'Receta', 'RecetaIngrediente', 'ValeSalida',
  'ValeSalidaItem', 'ListaPrecio', 'PrecioProducto', 'ProductoCostHistory',
  'Anticipo', 'AnticipoMovimiento', 'DevolucionVenta', 'DevolucionVentaItem',
  'FiscalDocument', 'FiscalEmisionEvent', 'PeriodoContable', 'CuentaContable',
  'Diario', 'CashPaymentInterestAllocation', 'Asiento', 'AsientoLinea',
  'CheckpointContableFormal',
  'CuentaRolTenant', 'SnapshotPeriodo', 'AperturaPeriodo', 'AperturaPeriodoSolicitud', 'InicializacionContable',
  'InventarioInicialFuente', 'SaldoSnapshot',
  'AuditoriaPeriodo', 'AuditoriaEscrituraBancaria', 'AuditoriaEscrituraInventario',
  'AuditoriaMovimientoInventario', 'EvidenciaReversoBancario',
  'Review', 'ReviewPrompt', 'TipoContratoCustom',
] as const;
const CHILD_OWNER_PATHS = {
  VentaItem: 'Venta.tenantId AND Producto.tenantId',
  Attendance: 'Empleado.tenantId',
  EmployeeWorkSchedule: 'Empleado.tenantId',
  VacationRequest: 'Empleado.tenantId',
  VacationAccrual: 'Empleado.tenantId',
  ContratoVersion: 'Contrato.tenantId',
  ContratoFirma: 'Contrato.tenantId',
  ContratoAprobacion: 'Contrato.tenantId',
  ContratoArchivo: 'Contrato.tenantId',
  ContratoAlerta: 'Contrato.tenantId',
  OfertaItem: 'Oferta.tenantId AND optional Producto.tenantId AND optional Servicios.tenantId',
  ReciboOrdenReparacion: 'OrdenReparacion.tenantId',
  PrecioProducto: 'ListaPrecio.tenantId AND Producto.tenantId',
  ProductoCostHistory: 'Producto.tenantId',
  AnticipoMovimiento: 'Anticipo.tenantId (must be non-null)',
  DevolucionVentaItem: 'DevolucionVenta.tenantId AND DevolucionVenta.ventaId -> Venta.tenantId AND DevolucionVenta.ventaId === ventaItem.ventaId AND ventaItem.venta.tenantId AND ventaItem.producto.tenantId AND productoId === ventaItem.productoId',
  TierLealtad: 'ProgramaLealtad.tenantId',
} as const;

const PROTECTED_EVIDENCE_CANDIDATES = [
  'PagoDeuda', 'StockMoveLine', 'RestockIdempotencia', 'AffiliateCommissionLedger',
  'SalesAgentCommissionLedger', 'TenantLicensePayment', 'TenantAccountingPolicy',
  'FinancialAuxiliaryCheckpoint', 'FxEvidence', 'TemporalDocumentMoneySnapshot', 'TemporalOrderMoneyEvidence', 'DevolucionVenta',
  'FiscalDocument', 'FiscalEmisionEvent', 'CashPaymentInterestAllocation',
  'Asiento', 'AsientoLinea', 'SnapshotPeriodo', 'AperturaPeriodoSolicitud', 'InicializacionContable',
  'InventarioInicialFuente',
  'AuditoriaEscrituraBancaria', 'AuditoriaEscrituraInventario',
  'AuditoriaMovimientoInventario', 'EvidenciaReversoBancario',
  'CheckpointContableFormal',
  'PurchaseAllocation', 'PurchaseReceiptInvoiceAllocation',
  'ExpedienteRecuperacionBancaria', 'EventoRecuperacionBancaria',
] as const;
const PROTECTED_EVIDENCE_MODEL_SET: ReadonlySet<string> = new Set(PROTECTED_EVIDENCE_CANDIDATES);

/** Cycles have no reviewed deferred-write plan, so any selected member blocks restore. */
export const UNSUPPORTED_RESTORE_CYCLES = [
  ['Categoria'],
  ['Producto'],
  ['OrdenReparacion', 'Venta'],
  ['CuentaBancaria', 'MiEmpresa'],
  ['PeriodoContable'],
  ['CuentaContable'],
] as const;

const POLICY_RATIONALE: Record<TenantBackupPolicyKind, string> = {
  'tenant-direct': 'Tenant-owned candidate; scalar field and cross-tenant relation allowlists remain gated.',
  'tenant-child': 'Child-owned candidate; declared owner chain requires later relation validation.',
  'reference-only': 'Global/reference state is validated read-only and is never tenant-restored.',
  excluded: 'Control, security, external, or unsafe state is explicitly excluded from tenant artifacts.',
};

const DIRECT_OWNER_PATH_OVERRIDES: Readonly<Record<string, string>> = {
  TipoContratoCustom: 'tenantId; exclude legacy NULL rows',
  ProductoPlantilla:
    'tenantId; variant products reference the template through a composite tenant FK',
  UnidadConversion: 'tenantId; composite Producto and Unidad foreign keys',
  Lote: 'tenantId; composite Producto foreign key',
  Ubicacion: 'tenantId; composite Almacen and parent-location foreign keys',
  PurchaseReceiptInvoiceAllocation:
    'tenantId; composite CompraDocumentoItem and RecepcionItem foreign keys',
};

const DIRECT_RATIONALE_OVERRIDES: Readonly<Record<string, string>> = {
  TemporalOrderMoneyEvidence:
    'Tenant-owned protected order evidence candidate; export and restore remain gated by field, relation and revision policy.',
  TemporalDocumentMoneySnapshot:
    'Tenant-owned append-only documentary evidence candidate; retention and definitive deletion require review; '
    + 'export and restore remain gated by field, relation and revision policy.',
  RestockIdempotencia:
    'Tenant-owned replay evidence; review JSON receipt fields and same-tenant references before export or restore.',
  CuponCashbackLinea: 'Tenant-owned historical cashback evidence; restore only with matching CuponUso and ledger, pending full CRM backup manifest.',
  TipoContratoCustom:
    'Tenant-owned model; never infer tenant ownership for legacy NULL tenantId rows.',
  ProductoPlantilla:
    'ProductoPlantilla stores tenant-owned, non-sellable variant definitions; '
    + 'include only after relation and field validation.',
  UnidadConversion:
    'Tenant-owned conversion with tenantId and composite same-tenant Producto and Unidad references; '
    + 'relation and field review still gates export and restore.',
  Lote:
    'Tenant-owned lot with a same-tenant Producto reference; '
    + 'export and restore remain gated by field review.',
  Ubicacion:
    'Tenant-owned warehouse location with same-tenant Almacen and parent references; '
    + 'export and restore remain gated by relation review.',
  PurchaseReceiptInvoiceAllocation:
    'Tenant-owned invoice-to-receipt allocation with same-tenant CompraDocumentoItem and RecepcionItem references; '
    + 'export and restore remain gated by relation and field review.',
  ExpedienteRecuperacionBancaria:
    'Tenant-owned historical bank evidence and review state; export and restore remain gated by field review.',
  EventoRecuperacionBancaria:
    'Append-only tenant bank evidence decision; export and restore remain gated by field review.',
  MobileProductSyncChange:
    'Tenant-owned product and stock sync journal; retain with the matching product and stock snapshot to preserve tombstones.',
  MobileProductSyncCursor:
    'Tenant-owned product and stock sequence cursor; retain atomically with its journal to preserve incremental sync continuity.',
};

const EXCLUDED_RATIONALE_OVERRIDES: Readonly<Record<string, string>> = {
  AnalyticsCronCursor: 'Operational scheduling cursor and leases must not be restored into another environment.',
  AnalyticsCronEjecucion: 'Operational execution history is excluded from tenant business restore.',
  EntregaWebhookCrm: 'Operational delivery leases, retry metadata and idempotency; never restore automatically.',
  DestinoWebhookCrm: 'Approved operational destinations and secret references must not be restored across tenants or environments.',
  EventoLealtadOutbox:
    'Operational delivery state; exclude from tenant export and restore until replay and '
    + 'retention policy is reviewed to prevent duplicate external effects.',
};

const MODEL_ROWS: readonly TenantBackupModelPolicy[] = [
  ...DIRECT_TENANT_MODELS.map((model) => ({
    model,
    kind: 'tenant-direct' as const,
    ownerPath: DIRECT_OWNER_PATH_OVERRIDES[model] ?? 'tenantId',
    rationale: DIRECT_RATIONALE_OVERRIDES[model] ?? POLICY_RATIONALE['tenant-direct'],
    protectedEvidenceCandidate: PROTECTED_EVIDENCE_MODEL_SET.has(model),
  })),
  ...Object.entries(CHILD_OWNER_PATHS).map(([model, ownerPath]) => ({
    model,
    kind: 'tenant-child' as const,
    ownerPath,
    rationale: POLICY_RATIONALE['tenant-child'],
    protectedEvidenceCandidate: PROTECTED_EVIDENCE_MODEL_SET.has(model),
  })),
  ...REFERENCE_ONLY_MODELS.map((model) => ({
    model,
    kind: 'reference-only' as const,
    ownerPath: 'none; read-only reference',
    rationale: POLICY_RATIONALE['reference-only'],
    protectedEvidenceCandidate: PROTECTED_EVIDENCE_MODEL_SET.has(model),
  })),
  ...EXCLUDED_MODELS.map((model) => ({
    model,
    kind: 'excluded' as const,
    ownerPath: 'none; excluded',
    rationale: EXCLUDED_RATIONALE_OVERRIDES[model] ?? POLICY_RATIONALE.excluded,
    protectedEvidenceCandidate: PROTECTED_EVIDENCE_MODEL_SET.has(model),
  })),
];

const MANIFEST_RATIONALE_OVERRIDES: Readonly<Record<string, string>> = {
  RestockIdempotencia:
    'RestockIdempotencia preserves the request and result of a committed same-tenant restock; '
    + 'include only with the corresponding inventory and purchasing snapshot after field and relation review.',
  TipoContratoCustom:
    'Tenant-owned model; include only validated non-null tenantId rows and never infer legacy NULL ownership.',
  ProductoPlantilla:
    'ProductoPlantilla stores tenant-owned, non-sellable variant definitions; '
    + 'include only after relation and field validation.',
  UnidadConversion:
    'UnidadConversion is required to preserve tenant product-unit conversion state; '
    + 'include only after relation and field validation.',
  Lote:
    'Lote preserves tenant product batch identity and expiry metadata; '
    + 'include only after relation and field validation.',
  Ubicacion:
    'Ubicacion preserves the tenant warehouse hierarchy; '
    + 'include only after parent and warehouse relation validation.',
  PurchaseReceiptInvoiceAllocation:
    'PurchaseReceiptInvoiceAllocation preserves invoice-to-receipt FIFO cost and FX provenance evidence; '
    + 'include only after relation and field validation.',
  InventarioInicialFuente:
    'InventarioInicialFuente preserves the tenant opening inventory source and its immutable FIFO evidence; '
    + 'include only after relation and field validation.',
  AuditoriaEscrituraBancaria:
    'Immutable bank write audit supports verified historical account balances; '
    + 'include only after relation and field validation.',
  AuditoriaEscrituraInventario:
    'Immutable physical stock write audit supports verified historical quantities; '
    + 'include only after relation and field validation.',
  AuditoriaMovimientoInventario:
    'Immutable Kardex audit corroborates historical inventory movements; '
    + 'include only after relation and field validation.',
  EvidenciaReversoBancario:
    'Preserved reversal evidence supports historical bank reconstruction after source deletion; '
    + 'include only after relation and field validation.',
};

const MANIFEST_PRODUCT_IMPACT_OVERRIDES: Readonly<Record<string, string>> = {
  RestockIdempotencia:
    'Omission can allow a retry to duplicate stock or costs; export and restore are not yet approved.',
  TipoContratoCustom:
    'Legacy unattributed custom types remain excluded; current tenant rows are candidates only.',
  ProductoPlantilla:
    'Omission can lose tenant variant attributes and catalog grouping; '
    + 'restore eligibility is not yet approved.',
  UnidadConversion:
    'Omission can lose tenant conversion settings; export and restore eligibility remains '
    + 'blocked pending relation and ordering review.',
  Lote:
    'Omission can lose lot-level traceability and expiry data; restore eligibility is not yet approved.',
  Ubicacion:
    'Omission can lose warehouse hierarchy and location assignments; '
    + 'restore eligibility is not yet approved.',
  PurchaseReceiptInvoiceAllocation:
    'Omission can lose invoice-to-receipt FIFO cost and FX provenance evidence; '
    + 'restore eligibility is not yet approved.',
  InventarioInicialFuente:
    'Omission can lose opening inventory FIFO provenance and cost evidence; '
    + 'restore eligibility is not yet approved.',
  AuditoriaEscrituraBancaria:
    'Omission can make historical bank cutoffs unverifiable; restore eligibility is not yet approved.',
  AuditoriaEscrituraInventario:
    'Omission can make historical inventory quantities unverifiable; restore eligibility is not yet approved.',
  AuditoriaMovimientoInventario:
    'Omission can break Kardex corroboration at historical cutoffs; restore eligibility is not yet approved.',
  EvidenciaReversoBancario:
    'Omission can lose deleted-reversal provenance; restore eligibility is not yet approved.',
};

/**
 * @description Independently maintained business coverage expectation, separate from policy rows.
 * @param modelNames - Reviewed tenant-business model names from the policy inventory.
 * @returns Coverage entries that remain candidates until complete field policy review.
 */
function buildBusinessManifest(modelNames: readonly string[]): TenantBackupBusinessManifestEntry[] {
  return modelNames.map((model) => ({
    model,
    disposition: 'candidate',
    rationale: MANIFEST_RATIONALE_OVERRIDES[model]
      ?? 'Tenant business data is expected to be represented; model-specific field and relation review is pending.',
    productImpact: MANIFEST_PRODUCT_IMPACT_OVERRIDES[model]
      ?? 'Omission can lose tenant operational, accounting, or historical data; eligibility is not yet approved.',
  }));
}

export const TENANT_BACKUP_BUSINESS_MANIFEST = buildBusinessManifest(BUSINESS_MODEL_NAMES);

const MODEL_POLICY_BY_NAME = new Map(MODEL_ROWS.map((policy) => [policy.model, policy]));

/**
 * @description Returns the explicit model policy without applying any implicit default.
 * @param model - Exact Prisma model name.
 * @returns Reviewed model policy, or undefined when the model is unclassified.
 */
export function getModelPolicy(model: string): TenantBackupModelPolicy | undefined {
  return MODEL_POLICY_BY_NAME.get(model);
}

/**
 * @description Compares supplied generated-model names with the explicit policy registry.
 * @param dmmfModels - Model names from generated Prisma DMMF metadata only.
 * @returns Unknown, missing, and duplicate model policy names; any nonempty list blocks coverage.
 */
export function inspectPolicyCoverage(dmmfModels: readonly { name: string }[]) {
  const supplied = dmmfModels.map(({ name }) => name);
  const suppliedNames = new Set(supplied);
  const policyNames = MODEL_ROWS.map(({ model }) => model);
  const policyNameSet = new Set(policyNames);

  return {
    unknownModels: [...new Set(supplied.filter((name) => !policyNameSet.has(name)))].sort(),
    unregisteredModels: [...policyNameSet].filter((name) => !suppliedNames.has(name)).sort(),
    duplicatePolicies: [...new Set(policyNames.filter((name, index) => policyNames.indexOf(name) !== index))].sort(),
  };
}

/**
 * @description Finds selected models that participate in known unsupported relation cycles.
 * @param selectedModels - Exact model names selected by a future policy evaluation.
 * @returns Every intersecting cycle, which must block the operation until explicitly reviewed.
 */
export function findUnsupportedRestoreCycles(selectedModels: readonly string[]) {
  const selected = new Set(selectedModels);
  return UNSUPPORTED_RESTORE_CYCLES.filter((cycle) => cycle.some((model) => selected.has(model)));
}

/**
 * @description Finds business-manifest entries without an eligible tenant ownership class.
 * @param manifest - Independent business coverage manifest to validate.
 * @param policies - Explicit registry rows; defaults to the checked-in registry.
 * @returns Missing and ineligible business model names; any result blocks future wiring.
 */
export function inspectBusinessManifestCoverage(
  manifest: readonly TenantBackupBusinessManifestEntry[] = TENANT_BACKUP_BUSINESS_MANIFEST,
  policies: readonly TenantBackupModelPolicy[] = MODEL_ROWS,
) {
  const policyByName = new Map(policies.map((policy) => [policy.model, policy]));
  const missingBusinessModels = manifest
    .filter(({ model }) => !policyByName.has(model))
    .map(({ model }) => model);
  const ineligibleBusinessModels = manifest
    .filter(({ model }) => {
      const kind = policyByName.get(model)?.kind;
      return kind !== 'tenant-direct' && kind !== 'tenant-child';
    })
    .map(({ model }) => model);

  return { missingBusinessModels, ineligibleBusinessModels };
}

/**
 * @description Requires a child model's owner path to exactly match its reviewed registry path.
 * @param model - Exact Prisma model name.
 * @param ownerPath - Canonical DMMF-derived path being checked.
 * @returns True only for a child model with the exact declared owner path.
 */
export function matchesDeclaredChildOwnerPath(model: string, ownerPath: string): boolean {
  const policy = getModelPolicy(model);
  return policy?.kind === 'tenant-child' && policy.ownerPath === ownerPath;
}
