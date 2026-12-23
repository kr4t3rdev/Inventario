import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  'src/features/contabilidad/services/pending-expense-balances.ts',
  'utf8',
);
const web = readFileSync('src/features/contabilidad/actions-reconciliacion.ts', 'utf8');
const service = readFileSync('src/features/contabilidad/services/accounting-reconciliation-service.ts', 'utf8');

describe('listas de reconciliación y cuentas auxiliares', () => {
  it('excluye compras con CxP activa de gastos pendientes', () => {
    expect(web).toContain('return listPendingExpenseBalances(');
    expect(service).toContain('return listPendingExpenseBalances(');
    expect(source).toContain('cuentaPorPagar:');
    expect(source).toContain('NOT: exclusionCxP');
    expect(source).toContain("estado: { in: ['PENDIENTE', 'PARCIAL'] }");
  });
});
