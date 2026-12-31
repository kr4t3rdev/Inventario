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
]
