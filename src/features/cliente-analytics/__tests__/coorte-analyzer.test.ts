import { describe, expect, it } from 'vitest';
import { analizarCohortes, calcularRetencion, cohortePeriodo, type ClienteCohorte } from '../services/coorte-analyzer';
import { cohorteAdquisicion } from '../services/rfm-calculator';

const cliente = (clienteId: string, fechas: string[], totalGastado: number): ClienteCohorte => ({
  clienteId, primeraCompra: new Date(fechas[0]), compras: fechas.map(f => new Date(f)),
  totalGastado, canalAdquisicion: 'TODOS',
});

describe('cohortes de adquisición', () => {
  it('retención por meses desde adquisición, excluye meses aún no observables', () => {
    const miembros = [
      cliente('a', ['2026-01-10T00:00:00Z', '2026-02-15T00:00:00Z'], 10000),
      cliente('b', ['2026-03-10T00:00:00Z'], 3000),
    ];
    const corte = new Date('2026-04-01T00:00:00Z');
    expect(calcularRetencion(miembros, 1, corte)).toBe(100);
    expect(calcularRetencion(miembros, 2, corte)).toBe(0);
    expect(calcularRetencion(miembros, 3, corte)).toBeNull();
    const [r] = analizarCohortes(miembros, corte);
    expect(r).toMatchObject({ periodo: '2026-Q1', canalAdquisicion: null, totalClientes: 2,
      ltvPromedio: 6500, aovPromedio: 4333, diasHastaSegunda: 36 });
    expect(miembros[0].compras.map(c => c.toISOString())).toEqual(['2026-01-10T00:00:00.000Z','2026-02-15T00:00:00.000Z']);
  });

  it('usa el mismo periodo UTC en RFM y cohortes', () => {
    const borde = new Date('2026-04-01T00:01:00Z');
    expect(cohortePeriodo(borde)).toBe('2026-Q2');
    expect(cohorteAdquisicion(borde)).toBe('2026-Q2');
  });
});
