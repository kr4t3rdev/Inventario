import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { crearEventoLealtad, type EventoLealtadInput } from '../services/evento-lealtad';
import { retenerEventoLealtad } from '../services/outbox-lealtad';
import { tieneLicenciaWebhook } from '../services/webhook-licencia';
import { encolarEntregasCrm } from '../services/webhook-encolar';
vi.mock('../services/webhook-licencia', () => ({ tieneLicenciaWebhook: vi.fn() }));
vi.mock('../services/webhook-encolar', () => ({ encolarEntregasCrm: vi.fn() }));

beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false'); });
afterEach(() => vi.unstubAllEnvs());

const input = {
  tipo: 'puntos_acumulados', tenantId: 't-1', clienteId: 'c-1',
  referenciaId: 'v-1', datos: { puntos: 3 }, ahora: new Date('2026-12-01T00:00:00Z'),
} as const;
const { ocurridoEn, ...evento } = crearEventoLealtad(input);
const fila = { ...evento, ocurridoEn: new Date(ocurridoEn), estado: 'RETENIDO' };

function db() {
  const mock = { createMany: vi.fn().mockResolvedValue({ count: 1 }), findFirst: vi.fn() };
  const tx = { eventoLealtadOutbox: mock } as unknown as Prisma.TransactionClient;
  return { mock, tx };
}

describe('outbox transaccional de lealtad', () => {
  it('inserta solo el evento canónico retenido, sin enviar ni modificar registros', async () => {
    const { mock, tx } = db();
    const red = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('sin red'));
    try {
      expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(true);
      expect(mock.createMany).toHaveBeenCalledWith({ data: fila, skipDuplicates: true });
      expect(mock.findFirst).not.toHaveBeenCalled();
      expect(red).not.toHaveBeenCalled();
    } finally { red.mockRestore(); }
  });

  it('replay idéntico conserva la fila original y aporta false', async () => {
    const { mock, tx } = db();
    mock.createMany.mockResolvedValue({ count: 0 });
    mock.findFirst.mockResolvedValue(fila);
    expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(false);
    expect(mock.findFirst).toHaveBeenCalledWith({ where: { tenantId: 't-1', id: evento.id } });
  });

  it.each([null, { ...fila, clienteId: 'c-2' }, { ...fila, datos: { puntos: 4 } },
    { ...fila, ocurridoEn: new Date(0) }, { ...fila, tenantId: 't-2' },
  ])('falla ante conflicto o fila no encontrada', async (previa) => {
    const { mock, tx } = db();
    mock.createMany.mockResolvedValue({ count: 0 });
    mock.findFirst.mockResolvedValue(previa);
    await expect(runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).rejects.toThrow();
  });

  it('rechaza contexto ausente/ajeno y entrada inválida antes de escribir', async () => {
    const { mock, tx } = db();
    await expect(retenerEventoLealtad(tx, input)).rejects.toThrow();
    await expect(runWithTenantContext('t-2', () => retenerEventoLealtad(tx, input))).rejects.toThrow();
    const inválido = { ...input, datos: { puntos: 3, email: 'x@example.test' } } as EventoLealtadInput;
    await expect(runWithTenantContext('t-1', () => retenerEventoLealtad(tx, inválido))).rejects.toThrow();
    expect(mock.createMany).not.toHaveBeenCalled();
  });

  it('propaga errores de persistencia para que el negocio revierta', async () => {
    const { mock, tx } = db();
    mock.createMany.mockRejectedValue(new Error('error simulado'));
    await expect(runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input)))
      .rejects.toThrow('error simulado');
  });
});

it('solo nuevo evento, flag y licencia externa encolan en la misma transacción', async () => {
  const { mock, tx } = db();
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  vi.mocked(tieneLicenciaWebhook).mockResolvedValue(true);
  expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(true);
  expect(tieneLicenciaWebhook).toHaveBeenCalledWith(tx, 't-1', expect.any(Date));
  expect(encolarEntregasCrm).toHaveBeenCalledExactlyOnceWith(tx, { tenantId: 't-1', eventoId: evento.id, ahora: expect.any(Date) }, true);
  expect(vi.mocked(encolarEntregasCrm).mock.invocationCallOrder[0]).toBeGreaterThan(mock.createMany.mock.invocationCallOrder[0]);
  mock.createMany.mockResolvedValue({ count: 0 });
  mock.findFirst.mockResolvedValue(fila);
  expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(false);
  expect(encolarEntregasCrm).toHaveBeenCalledTimes(1);
});
it('captura interna independiente de permiso delivery y fallo de cola revierte', async () => {
  const { tx } = db();
  expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(true);
  expect(tieneLicenciaWebhook).not.toHaveBeenCalled();
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  vi.mocked(tieneLicenciaWebhook).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).toBe(true);
  expect(encolarEntregasCrm).not.toHaveBeenCalled();
  vi.mocked(encolarEntregasCrm).mockRejectedValueOnce(new Error('cola indisponible'));
  await expect(runWithTenantContext('t-1', () => retenerEventoLealtad(tx, input))).rejects.toThrow('cola indisponible');
});
