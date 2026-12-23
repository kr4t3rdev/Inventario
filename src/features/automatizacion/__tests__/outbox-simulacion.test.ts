import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { simularEventoRetenido } from '../services/outbox-simulacion';

const evento = crearEventoLealtad({
  tenantId: 't-1', clienteId: 'c-1', referenciaId: 'v-1',
  tipo: 'COMPRA_COMPLETADA', datos: { totalCentavos: 450 }, ahora: new Date(0),
});
const fila = { ...evento, ocurridoEn: new Date(evento.ocurridoEn), estado: 'RETENIDO',
  simuladoEn: null, destinoSimulado: null };
const ahora = new Date('2026-12-01T00:00:00Z');
const input = { tenantId: 't-1', id: evento.id, ahora };
const simulada = { ...fila, estado: 'SIMULADO', simuladoEn: ahora, destinoSimulado: 'SIMULADOR_LOCAL' };

function fixture() {
  const mock = { findFirst: vi.fn().mockResolvedValue(fila),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }) };
  const tx = { eventoLealtadOutbox: mock, $queryRaw: vi.fn().mockResolvedValue([]) } as unknown as Prisma.TransactionClient;
  return { tx, mock };
}

describe('simulación de evento retenido', () => {
  it('registra solo destino sintético mediante transición condicional y no llama a la red', async () => {
    const { tx, mock } = fixture();
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('sin red'));
    try {
      expect(await runWithTenantContext('t-1', () => simularEventoRetenido(tx, input))).toBe(true);
      expect(mock.findFirst).toHaveBeenCalledWith({ where: { tenantId: 't-1', id: evento.id } });
      expect(mock.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 't-1', id: evento.id, estado: 'RETENIDO', entregas: { none: {} } },
        data: { estado: 'SIMULADO', simuladoEn: ahora, destinoSimulado: 'SIMULADOR_LOCAL' },
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it('replay ya simulado o carrera concurrente no reescriben el resultado', async () => {
    const { tx, mock } = fixture();
    mock.findFirst.mockResolvedValueOnce(simulada);
    expect(await runWithTenantContext('t-1', () => simularEventoRetenido(tx, input))).toBe(false);
    expect(mock.updateMany).not.toHaveBeenCalled();
    mock.updateMany.mockResolvedValueOnce({ count: 0 });
    mock.findFirst.mockResolvedValueOnce(fila).mockResolvedValueOnce(simulada);
    expect(await runWithTenantContext('t-1', () => simularEventoRetenido(tx, input))).toBe(false);
  });

  it.each([null, { ...fila, version: 2 }, { ...fila, tenantId: 'ajeno' },
    { ...fila, referenciaId: 'otra' }, { ...fila, datos: { email: 'x@example.test' } },
    { ...fila, estado: 'ENVIADO' }, { ...fila, estado: 'SIMULADO' },
  ])('no procesa filas inválidas', async (row) => {
    const { tx, mock } = fixture();
    mock.findFirst.mockResolvedValue(row);
    await expect(runWithTenantContext('t-1', () => simularEventoRetenido(tx, input))).rejects.toThrow();
    expect(mock.updateMany).not.toHaveBeenCalled();
  });

  it('no hace consultas con otro tenant, id inválido o fecha inválida', async () => {
    const { tx, mock } = fixture();
    await expect(simularEventoRetenido(tx, input)).rejects.toThrow();
    await expect(runWithTenantContext('t-2', () => simularEventoRetenido(tx, input))).rejects.toThrow();
    await expect(runWithTenantContext('t-1', () => simularEventoRetenido(tx, { ...input, id: 'otra' }))).rejects.toThrow();
    await expect(runWithTenantContext('t-1', () => simularEventoRetenido(tx, { ...input, ahora: new Date(NaN) }))).rejects.toThrow();
    expect(mock.findFirst).not.toHaveBeenCalled();
  });
});
