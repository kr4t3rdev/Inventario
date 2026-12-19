import { describe, expect, it, vi } from 'vitest';

describe('financial control balances at cutoff', () => {
  it('reconstructs CxC, CxP, debt and capital before the exclusive cutoff', async () => {
    const { readFinancialControlBalancesAtCutoffInTransaction } = await import(
      './financial-control-balances-at-cutoff'
    );
    const cutoff = new Date('2026-12-01T00:00:00.000Z');
    const aggregate = vi.fn()
      .mockResolvedValueOnce({ _sum: { debe: '0', haber: '0' } })
      .mockResolvedValueOnce({ _sum: { debe: '200', haber: '75' } })
      .mockResolvedValueOnce({ _sum: { debe: '25', haber: '100' } })
      .mockResolvedValueOnce({ _sum: { debe: '20', haber: '120' } })
      .mockResolvedValueOnce({ _sum: { debe: '0', haber: '500' } })
      .mockResolvedValueOnce({ _sum: { debe: '10', haber: '20' } })
      .mockResolvedValueOnce({ _sum: { debe: '60', haber: '10' } })
      .mockResolvedValueOnce({ _sum: { debe: '40', haber: '15' } })
      .mockResolvedValueOnce({ _sum: { debe: '0', haber: '100' } })
      .mockResolvedValueOnce({ _sum: { debe: '0', haber: '50' } });
    const tx = {
      cuentaRolTenant: { findMany: vi.fn().mockResolvedValue([
        { rol: 'CAJA_PRINCIPAL', cuentaId: 'cash', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } },
        { rol: 'CXC_CLIENTES', cuentaId: 'ar', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } },
        { rol: 'CXP_PROVEEDORES', cuentaId: 'ap', cuenta: { tipo: 'PASIVO', naturaleza: 'ACREEDORA' } },
        { rol: 'DEUDAS_RECIBIDAS', cuentaId: 'debt', cuenta: { tipo: 'PASIVO', naturaleza: 'ACREEDORA' } },
        { rol: 'CAPITAL_SOCIAL', cuentaId: 'capital', cuenta: { tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' } },
        { rol: 'ANTICIPOS_CLIENTES', cuentaId: 'customer-advance', cuenta: { tipo: 'PASIVO', naturaleza: 'ACREEDORA' } },
        { rol: 'PRESTAMOS_OTORGADOS', cuentaId: 'loan', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } },
        { rol: 'ANTICIPOS_PROVEEDORES', cuentaId: 'supplier-advance', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } },
        { rol: 'RESULTADOS_ACUMULADOS', cuentaId: 'retained', cuenta: { tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' } },
        { rol: 'RESULTADO_PERIODO', cuentaId: 'period-result', cuenta: { tipo: 'PATRIMONIO', naturaleza: 'ACREEDORA' } },
      ]) },
      asientoLinea: { aggregate },
    };

    const balances = await readFinancialControlBalancesAtCutoffInTransaction(tx as never, {
      tenantId: 'tenant-1', cutoff,
    });

    expect(balances).toEqual([
      { role: 'CAJA_PRINCIPAL', accountId: 'cash', amount: '0' },
      { role: 'CXC_CLIENTES', accountId: 'ar', amount: '125' },
      { role: 'CXP_PROVEEDORES', accountId: 'ap', amount: '75' },
      { role: 'DEUDAS_RECIBIDAS', accountId: 'debt', amount: '100' },
      { role: 'CAPITAL_SOCIAL', accountId: 'capital', amount: '500' },
      { role: 'ANTICIPOS_CLIENTES', accountId: 'customer-advance', amount: '10' },
      { role: 'PRESTAMOS_OTORGADOS', accountId: 'loan', amount: '50' },
      { role: 'ANTICIPOS_PROVEEDORES', accountId: 'supplier-advance', amount: '25' },
      { role: 'RESULTADOS_ACUMULADOS', accountId: 'retained', amount: '100' },
      { role: 'RESULTADO_PERIODO', accountId: 'period-result', amount: '50' },
    ]);
    expect(aggregate).toHaveBeenCalledTimes(10);
    for (const call of aggregate.mock.calls) {
      expect(call[0].where).toMatchObject({
        tenantId: 'tenant-1',
        asiento: {
          tenantId: 'tenant-1',
          fecha: { lt: cutoff },
          OR: [
            { estado: 'CONTABILIZADO' },
            { estado: 'ANULADO', revertidoPorId: { not: null } },
          ],
        },
      });
    }
  });

  it('rejects a tenant whose CxC or CxP control account is missing', async () => {
    const { readFinancialControlBalancesAtCutoffInTransaction } = await import(
      './financial-control-balances-at-cutoff'
    );
    const tx = {
      cuentaRolTenant: { findMany: vi.fn().mockResolvedValue([
        { rol: 'CXC_CLIENTES', cuentaId: 'ar', cuenta: { tipo: 'ACTIVO', naturaleza: 'DEUDORA' } },
      ]) },
      asientoLinea: { aggregate: vi.fn() },
    };

    await expect(readFinancialControlBalancesAtCutoffInTransaction(tx as never, {
      tenantId: 'tenant-1', cutoff: new Date('2026-12-01T00:00:00.000Z'),
    })).rejects.toThrow('Saldos auxiliares no verificables al corte');
    expect(tx.asientoLinea.aggregate).not.toHaveBeenCalled();
  });

  it('requires and reconstructs advance, loan and retained-result control roles', async () => {
    const { readFinancialControlBalancesAtCutoffInTransaction } = await import(
      './financial-control-balances-at-cutoff'
    );
    const definitions = [
      ['CAJA_PRINCIPAL', 'ACTIVO', 'DEUDORA'],
      ['CXC_CLIENTES', 'ACTIVO', 'DEUDORA'],
      ['CXP_PROVEEDORES', 'PASIVO', 'ACREEDORA'],
      ['DEUDAS_RECIBIDAS', 'PASIVO', 'ACREEDORA'],
      ['CAPITAL_SOCIAL', 'PATRIMONIO', 'ACREEDORA'],
      ['ANTICIPOS_CLIENTES', 'PASIVO', 'ACREEDORA'],
      ['PRESTAMOS_OTORGADOS', 'ACTIVO', 'DEUDORA'],
      ['ANTICIPOS_PROVEEDORES', 'ACTIVO', 'DEUDORA'],
      ['RESULTADOS_ACUMULADOS', 'PATRIMONIO', 'ACREEDORA'],
      ['RESULTADO_PERIODO', 'PATRIMONIO', 'ACREEDORA'],
    ] as const;
    const tx = {
      cuentaRolTenant: { findMany: vi.fn().mockResolvedValue(definitions.map(([rol, tipo, naturaleza]) => ({
        rol, cuentaId: rol, cuenta: { tipo, naturaleza },
      }))) },
      asientoLinea: { aggregate: vi.fn().mockImplementation(async ({ where }) => {
        const definition = definitions.find(([rol]) => rol === where.cuentaId);
        const amount = where.cuentaId === 'CAPITAL_SOCIAL' ? 500 : 10;
        return { _sum: {
          debe: definition?.[2] === 'DEUDORA' ? amount : 0,
          haber: definition?.[2] === 'ACREEDORA' ? amount : 0,
        } };
      }) },
    };

    const balances = await readFinancialControlBalancesAtCutoffInTransaction(tx as never, {
      tenantId: 'tenant-1', cutoff: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(balances.map(({ role }) => role)).toEqual([
      'CAJA_PRINCIPAL',
      'CXC_CLIENTES', 'CXP_PROVEEDORES', 'DEUDAS_RECIBIDAS', 'CAPITAL_SOCIAL',
      'ANTICIPOS_CLIENTES', 'PRESTAMOS_OTORGADOS', 'ANTICIPOS_PROVEEDORES',
      'RESULTADOS_ACUMULADOS', 'RESULTADO_PERIODO',
    ]);
    expect(balances.find(({ role }) => role === 'ANTICIPOS_CLIENTES')?.amount).toBe('10');
    expect(balances.find(({ role }) => role === 'PRESTAMOS_OTORGADOS')?.amount).toBe('10');
    expect(balances.find(({ role }) => role === 'RESULTADOS_ACUMULADOS')?.amount).toBe('10');
    expect(tx.asientoLinea.aggregate).toHaveBeenCalledTimes(definitions.length);

    const roles = await tx.cuentaRolTenant.findMany() as Array<{ rol: string; cuentaId: string }>;
    tx.cuentaRolTenant.findMany.mockResolvedValue(roles.map((role) =>
      role.rol === 'PRESTAMOS_OTORGADOS' ? { ...role, cuentaId: 'CXC_CLIENTES' } : role,
    ));
    tx.asientoLinea.aggregate.mockClear();
    await expect(readFinancialControlBalancesAtCutoffInTransaction(tx as never, {
      tenantId: 'tenant-1', cutoff: new Date('2026-12-01T00:00:00.000Z'),
    })).rejects.toThrow('Saldos auxiliares no verificables al corte');
    expect(tx.asientoLinea.aggregate).not.toHaveBeenCalled();
  });

});
