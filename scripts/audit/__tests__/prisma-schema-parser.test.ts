import { describe, expect, it } from 'vitest';
import { parsePrismaSchemaModels } from '../prisma-schema-parser';

describe('parsePrismaSchemaModels', () => {
  it('recupera los nombres de modelos y campos, ignorando comentarios y atributos', () => {
    const schema = `
// Modelo con comentario
model TenantLicense {
  tenantLicenseId String @id
  tenantId        String
  plan            Plan   @relation(fields: [planId], references: [planId])

  @@index([tenantId])
}

model Plan {
  planId String @id
}
`;

    expect(parsePrismaSchemaModels(schema)).toEqual([
      {
        name: 'TenantLicense',
        fields: [
          { name: 'tenantLicenseId', type: 'String', attributes: '@id' },
          { name: 'tenantId', type: 'String', attributes: '' },
          {
            name: 'plan',
            type: 'Plan',
            attributes: '@relation(fields: [planId], references: [planId])',
          },
        ],
        attributes: ['@@index([tenantId])'],
      },
      {
        name: 'Plan',
        fields: [{ name: 'planId', type: 'String', attributes: '@id' }],
        attributes: [],
      },
    ]);
  });

  it('devuelve una lista vacía si no hay declaraciones model', () => {
    expect(parsePrismaSchemaModels('enum Role { ADMIN USER }')).toEqual([]);
  });
});
