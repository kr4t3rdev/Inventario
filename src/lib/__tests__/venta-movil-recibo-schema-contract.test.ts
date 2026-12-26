import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const schema = readFileSync(join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
const migration = readFileSync(
  join(process.cwd(), 'prisma', 'migrations', '20261226000100_venta_movil_recibo_relacion', 'migration.sql'),
  'utf8',
);

function model(name: string): string {
  const match = schema.match(new RegExp(String.raw`^model ${name} \{([\s\S]*?)^\}`, 'm'));
  if (!match) throw new Error(`Prisma model not found: ${name}`);
  return match[1];
}

describe('VentaMovilRecibo documentary model contract', () => {
  it('links one receipt to its immutable company and sale document', () => {
    const sale = model('Venta');
    const receipt = model('VentaMovilRecibo');
    expect(sale).toMatch(/^\s*reciboMovil\s+VentaMovilRecibo\?$/m);
    expect(sale).toContain('@@unique([tenantId, ventaId])');
    expect(receipt).toContain('@@unique([tenantId, ventaId])');
    expect(receipt).toMatch(
      /@relation\(fields: \[tenantId, ventaId\], references: \[tenantId, ventaId\], onDelete: Restrict, onUpdate: Restrict\)/,
    );
    // Operator attribution remains recorded, not a cascading lifecycle relation.
    expect(receipt).toMatch(/^\s*userId\s+String$/m);
    expect(receipt).toContain('@@id([tenantId, userId, clave])');
    expect(receipt).toMatch(/^\s*ventaId\s+String @unique$/m);
  });

  it('adds a validating restrictive relation without rewriting historical rows', () => {
    expect(migration).toContain('FOREIGN KEY ("tenantId", "ventaId")');
    expect(migration).toContain('REFERENCES "Venta"("tenantId", "ventaId")');
    expect(migration).toContain('ON DELETE RESTRICT ON UPDATE RESTRICT');
    expect(migration).not.toMatch(/\b(?:DROP|DELETE FROM|UPDATE\s+"|INSERT INTO|TRUNCATE|NOT VALID)\b/i);
  });
});
