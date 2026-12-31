// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectTenantFieldReview, type ModelFieldReview } from './field-review-gate'

const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8')

describe('tenant field review gate against versioned Prisma schema', () => {
  it('reports actual business/candidate coverage and blocks every unreviewed model', () => {
    const coverage = inspectTenantFieldReview(schema, [])
    expect(coverage.errors).toEqual([])
    expect(coverage.businessCount).toBe(132)
    expect(coverage.candidateCount).toBe(154)
    expect(coverage.reviewedModels).toEqual([])
    expect(coverage.blockedModels).toHaveLength(154)
    expect(coverage.missingFields).toContain('Categoria.parent')
    expect(coverage.missingFields).toContain('Unidad.tenant')
    expect(coverage.fieldReviewComplete).toBe(false)
  })

  it('rejects unknown or excluded model reviews and detects source parse gaps', () => {
    const review = (model: string): ModelFieldReview => ({
      model, ownerPath: 'tenantId', modelAttributes: [], fields: {},
    })
    const result = inspectTenantFieldReview(schema, [review('User'), review('Unknown')])
    expect(result.errors).toEqual(expect.arrayContaining(['invalid-manifest-model:User', 'invalid-manifest-model:Unknown']))
    expect(result.fieldReviewComplete).toBe(false)
    const broken = schema.replace('model Categoria {', 'model Categoria {\n  unrecognized syntax: ???')
    expect(inspectTenantFieldReview(broken, []).errors).toContain('schema-field-parse-gap:Categoria')
  })

  it('requires explicit reference/owner semantics, exact FK attributes and complete model constraints', () => {
    const review: ModelFieldReview = {
      model: 'Unidad', ownerPath: 'tenantId', modelAttributes: [], fields: {
        tenant: { signature: 'Tenant @relation(fields: [tenantId], references: [tenantId])',
          decision: 'payload', reason: 'incorrect relation decision' },
      },
    }
    const result = inspectTenantFieldReview(schema, [review])
    expect(result.blockedModels).toContain('Unidad')
    expect(result.missingFields).toContain('Unidad.tenant')
    review.fields.tenant.decision = 'reference-only'
    review.fields.tenant.signature = 'Tenant @relation(fields: [tenantId], references: [otherId])'
    expect(inspectTenantFieldReview(schema, [review]).missingFields).toContain('Unidad.tenant')
    expect(inspectTenantFieldReview(schema, [review, review]).errors).toContain('invalid-manifest-model:Unidad')
  })
})
