import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { readExternalSubledgerAtCutoff } from './external-subledger-at-cutoff';

describe('readExternalSubledgerAtCutoff', () => {
  it('rechaza una línea de control aunque falten todas las partidas operativas', async () => {
    const tx = {
      inicializacionContable: {
        findUnique: vi.fn().mockResolvedValue({
          idempotencyKey: 'init-1',
          cuentasPorCobrarIniciales: [],
          cuentasPorPagarIniciales: [],
        }),
      },
      asiento: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({
          fecha: new Date('2026-11-01T00:00:00Z'),
          estado: 'CONTABILIZADO',
          lineas: [{ cuentaId: 'mayor-cxc', orden: 1 }],
        }),
      },
      cuentaRolTenant: {
        findMany: vi.fn().mockResolvedValue([{ rol: 'CXC_CLIENTES', cuentaId: 'mayor-cxc' }]),
      },
    } as unknown as Prisma.TransactionClient;

    await expect(readExternalSubledgerAtCutoff(
      tx, 'tenant-1', new Date('2026-12-01T00:00:00Z'),
    )).rejects.toThrow('Línea de inicialización sin partida externa verificable');
  });
});
