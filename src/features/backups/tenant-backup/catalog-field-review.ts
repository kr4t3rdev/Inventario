import type { FieldReview, ModelFieldReview } from './field-review-gate'

const payload = (signature: string, reason: string): FieldReview => ({ signature, decision: 'payload', reason })
const inverse = (signature: string): FieldReview => ({
  signature, decision: 'inverse-only', reason: 'Reverse relationship represented by its owning model; no nested row export.',
})
const tenantRef: FieldReview = {
  signature: 'Tenant @relation(fields: [tenantId], references: [tenantId])',
  decision: 'reference-only', reason: 'Tenant identity is a read-only reference; no Tenant record is exported by this review.',
}
const blocked = (signature: string, reason: string): FieldReview => ({ signature, decision: 'blocked', reason })

/** Source field review, not a production export allowlist or restore certification. */
export const CATALOG_FIELD_REVIEW: readonly ModelFieldReview[] = [
  {
    model: 'Unidad', ownerPath: 'tenantId',
    modelAttributes: ['@@unique([tenantId, nombre])', '@@unique([tenantId, simbolo])',
      '@@unique([tenantId, unidadId])', '@@index([tenantId])'],
    fields: {
      unidadId: payload('String @id @default(cuid())', 'Preserve exact unit identity.'),
      nombre: payload('String', 'Preserve unit label.'),
      createdAt: payload('DateTime @default(now())', 'Preserve source creation timestamp.'),
      updatedAt: payload('DateTime @updatedAt', 'Preserve source update timestamp; restore policy still pending.'),
      simbolo: payload('String', 'Preserve unit symbol.'),
      tenantId: payload('String', 'Require exact authorized tenant, never infer ownership.'),
      dimension: payload('UnidadDimension @default(UNKNOWN)', 'Preserve documented dimension, including UNKNOWN without inference.'),
      productos: inverse('Producto[]'),
      conversionesComoOrigen: inverse('UnidadConversion[]'),
      tenant: tenantRef,
    },
  },
  {
    model: 'Categoria', ownerPath: 'tenantId',
    modelAttributes: ['@@unique([tenantId, catId])', '@@index([clasSectionId])',
      '@@index([clasSpecificId])', '@@index([tenantId])', '@@index([tenantId, parentId])'],
    fields: {
      catId: payload('String @id @default(cuid())', 'Preserve exact category identity.'),
      tenantId: payload('String', 'Require exact authorized tenant.'),
      nombre: payload('String', 'Preserve category label.'),
      createdAt: payload('DateTime @default(now())', 'Preserve source creation timestamp.'),
      updatedAt: payload('DateTime @updatedAt', 'Preserve source update timestamp; restore policy pending.'),
      descripcion: payload('String?', 'Preserve original description or null.'),
      parentId: blocked('String?', 'FK does not include tenantId; real same-tenant hierarchy evidence required.'),
      clasSectionId: blocked('String?', 'Classification reference semantics need explicit review.'),
      clasSpecificId: blocked('String?', 'Classification reference semantics need explicit review.'),
      parent: blocked('Categoria? @relation("CategoriaHierarchy", fields: [parentId], references: [catId], onDelete: Restrict)',
        'No export/restore until same-tenant parent closure and cycle checks are certified.'),
      subcategorias: inverse('Categoria[] @relation("CategoriaHierarchy")'),
      tenant: tenantRef,
      productos: inverse('Producto[]'),
      productosSubcategoria: inverse('Producto[] @relation("ProductoSubcategoria")'),
      reglasPutaway: inverse('ReglaPutaway[]'),
    },
  },
  {
    model: 'Almacen', ownerPath: 'tenantId',
    modelAttributes: ['@@unique([tenantId, almacenId])', '@@index([tenantId])'],
    fields: {
      almacenId: payload('String @id @default(cuid())', 'Preserve exact warehouse identity.'),
      tenantId: payload('String', 'Require exact authorized tenant.'),
      nombre: payload('String', 'Preserve original warehouse label.'),
      createdAt: payload('DateTime @default(now())', 'Preserve source creation time.'),
      updatedAt: payload('DateTime @updatedAt', 'Preserve source update time; restore policy pending.'),
      tenant: tenantRef,
      mermas: inverse('Merma[]'),
      productos: inverse('Producto[]'),
      puntosDeVenta: inverse('PuntoDeVenta[]'),
      transferenciasDestino: inverse('Transferencia[] @relation("TransferenciasDestino")'),
      transferenciasOrigen: inverse('Transferencia[] @relation("TransferenciasOrigen")'),
      ubicaciones: inverse('Ubicacion[]'),
    },
  },
  {
    model: 'UnidadConversion', ownerPath: 'tenantId; composite Producto and Unidad foreign keys',
    modelAttributes: ['@@unique([tenantId, productoId, unidadId])', '@@index([tenantId, productoId, baseUnidadId])'],
    fields: {
      id: payload('String @id @default(cuid())', 'Preserve conversion identity.'),
      tenantId: payload('String', 'Require authorized tenant in both composite FKs.'),
      productoId: payload('String', 'Preserve exact product reference; resolve only within tenant.'),
      baseUnidadId: payload('String', 'Preserve historical base unit; never infer from current catalog.'),
      unidadId: payload('String', 'Preserve destination unit; resolve only within tenant.'),
      factorAStock: payload('Decimal @db.Decimal(18, 8)', 'Preserve exact decimal scale; never round through JS Number.'),
      createdAt: payload('DateTime @default(now())', 'Preserve source creation time.'),
      updatedAt: payload('DateTime @updatedAt', 'Preserve source update time; restore policy pending.'),
      producto: {
        signature: 'Producto @relation(fields: [tenantId, productoId, baseUnidadId], references: [tenantId, id, unidadId], onDelete: Cascade, onUpdate: Restrict)',
        decision: 'tenant-relation', reason: 'Require the full same-tenant product and historical base-unit tuple; runtime closure test still pending.',
      },
      unidad: {
        signature: 'Unidad @relation(fields: [tenantId, unidadId], references: [tenantId, unidadId], onDelete: Restrict, onUpdate: Restrict)',
        decision: 'tenant-relation', reason: 'Require the same-tenant unit tuple; runtime closure test still pending.',
      },
    },
  },
  {
    model: 'GastoConcepto', ownerPath: 'tenantId',
    modelAttributes: ['@@unique([tenantId, conceptoId])', '@@unique([tenantId, nombre])', '@@index([tenantId])'],
    fields: {
      conceptoId: payload('String @id @default(cuid())', 'Preserve expense concept identity.'),
      tenantId: payload('String', 'Require exact authorized tenant.'),
      nombre: payload('String', 'Preserve original expense label.'),
      descripcion: payload('String?', 'Preserve description or null.'),
      isActive: payload('Boolean @default(true)', 'Preserve active/inactive state without substituting defaults.'),
      createdAt: payload('DateTime @default(now())', 'Preserve source creation time.'),
      updatedAt: payload('DateTime @updatedAt', 'Preserve source update time; restore policy pending.'),
      tenant: tenantRef,
      elementos: inverse('GastoElemento[]'),
      gastosDE: inverse('GastosDE[]'),
      gastosRecurrentes: inverse('GastoRecurrente[]'),
    },
  },
]
