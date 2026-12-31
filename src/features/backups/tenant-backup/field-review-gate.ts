import { parsePrismaSchemaModels } from '@/lib/db/prisma-schema-parser'
import { getModelPolicy, inspectPolicyCoverage, inspectBusinessManifestCoverage, TENANT_BACKUP_BUSINESS_MANIFEST } from './model-policy'

export type FieldReview = {
  signature: string
  decision: 'payload' | 'excluded' | 'reference-only' | 'tenant-relation' | 'inverse-only' | 'blocked'
  reason: string
}
export type ModelFieldReview = {
  model: string
  ownerPath: string
  modelAttributes: readonly string[]
  fields: Readonly<Record<string, FieldReview>>
}

/** Exact source metadata gate. Runtime Prisma 7 DMMF may omit FK metadata. */
export function inspectTenantFieldReview(schema: string, manifest: readonly ModelFieldReview[]) {
  const models = parsePrismaSchemaModels(schema)
  const modelNames = new Set(models.map(model => model.name))
  const errors: string[] = []
  const policy = inspectPolicyCoverage(models)
  const business = inspectBusinessManifestCoverage()
  if (Object.values(policy).some(items => items.length)) errors.push('model-policy-drift')
  if (Object.values(business).some(items => items.length)) errors.push('business-policy-drift')
  const declared = [...schema.matchAll(/^\s*model\s+(\w+)\s*\{/gm)].map(match => match[1])
  if (declared.length !== models.length || modelNames.size !== models.length ||
      declared.some(name => !modelNames.has(name))) errors.push('schema-model-parse-gap')
  // Existing parser ignores unrecognized lines; require exact reconstruction of each body.
  for (const match of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const model = models.find(item => item.name === match[1])
    const raw = match[2].split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('//'))
    const parsed = model ? [
      ...model.fields.map(field => [field.name, field.type, field.attributes].filter(Boolean).join(' ')),
      ...model.attributes,
    ] : []
    const normalize = (line: string) => line.replace(/^([A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\[\]|\?)?)\s*/, '$1 $2 ').trim()
    // Normalize field alignment only; attribute text and FK definitions must remain exact.
    if (JSON.stringify(raw.map(normalize).sort()) !== JSON.stringify(parsed.sort())) errors.push(`schema-field-parse-gap:${match[1]}`)
  }
  const candidates = models.filter(model => {
    const kind = getModelPolicy(model.name)?.kind
    return kind === 'tenant-direct' || kind === 'tenant-child'
  })
  const byName = new Map<string, ModelFieldReview>()
  for (const item of manifest) {
    if (byName.has(item.model) || !candidates.some(model => model.name === item.model)) {
      errors.push(`invalid-manifest-model:${item.model}`)
    }
    byName.set(item.model, item)
  }
  const reviewedModels: string[] = []
  const blockedModels: string[] = []
  const missingFields: string[] = []
  for (const model of candidates) {
    const review = byName.get(model.name)
    const fieldNames = new Set(model.fields.map(field => field.name))
    let complete = Boolean(review) && review?.ownerPath === getModelPolicy(model.name)?.ownerPath &&
      JSON.stringify(review?.modelAttributes) === JSON.stringify(model.attributes)
    if (review && Object.keys(review.fields).some(name => !fieldNames.has(name))) complete = false
    for (const field of model.fields) {
      const item = review?.fields[field.name]
      const target = field.type.replace(/(?:\[\]|\?)$/, '')
      const relation = modelNames.has(target)
      const targetKind = getModelPolicy(target)?.kind
      const hasFk = /\bfields\s*:/.test(field.attributes)
      const validDecision = relation
        ? (item?.decision === 'inverse-only' && !hasFk) ||
          (item?.decision === 'reference-only' && hasFk && targetKind === 'reference-only') ||
          (item?.decision === 'tenant-relation' && hasFk && (targetKind === 'tenant-direct' || targetKind === 'tenant-child'))
        : item?.decision === 'payload' || item?.decision === 'excluded'
      if (!item || !item.reason.trim() || !validDecision ||
          item.signature !== [field.type, field.attributes].filter(Boolean).join(' ')) {
        complete = false
        missingFields.push(`${model.name}.${field.name}`)
      }
    }
    if (complete) reviewedModels.push(model.name)
    else blockedModels.push(model.name)
  }
  return {
    metadataSource: 'versioned-prisma-schema' as const,
    candidateCount: candidates.length, businessCount: TENANT_BACKUP_BUSINESS_MANIFEST.length,
    reviewedModels, blockedModels, missingFields, errors,
    fieldReviewComplete: errors.length === 0 && blockedModels.length === 0 && candidates.length > 0,
  }
}
