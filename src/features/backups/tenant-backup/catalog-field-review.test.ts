// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectTenantFieldReview } from './field-review-gate'
import { CATALOG_FIELD_REVIEW } from './catalog-field-review'

const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8')

describe('catalog source field review, coverage only', () => {
  it('reviews Unidad fields but keeps Categoria and every unreviewed model blocked', () => {
    const result = inspectTenantFieldReview(schema, CATALOG_FIELD_REVIEW)
    expect(result.errors).toEqual([])
    expect(result.reviewedModels).toEqual(['Unidad'])
    expect(result.blockedModels).toHaveLength(153)
    expect(result.blockedModels).toContain('Categoria')
    expect(result.missingFields.filter(field => field.startsWith('Categoria.')).sort()).toEqual([
      'Categoria.clasSectionId', 'Categoria.clasSpecificId', 'Categoria.parent', 'Categoria.parentId',
    ])
    expect(result.fieldReviewComplete).toBe(false)
  })

  it('blocks a previously reviewed unit when source field or relation constraints drift', () => {
    const changed = schema.replace('  simbolo                String', '  simbolo                String?')
    const result = inspectTenantFieldReview(changed, CATALOG_FIELD_REVIEW)
    expect(result.blockedModels).toContain('Unidad')
    expect(result.missingFields).toContain('Unidad.simbolo')
    const relation = schema.replace('  tenant                 Tenant          @relation(fields: [tenantId], references: [tenantId])',
      '  tenant                 Tenant          @relation(fields: [tenantId], references: [tenantId], onDelete: Restrict)')
    expect(inspectTenantFieldReview(relation, CATALOG_FIELD_REVIEW).blockedModels).toContain('Unidad')
  })
})
