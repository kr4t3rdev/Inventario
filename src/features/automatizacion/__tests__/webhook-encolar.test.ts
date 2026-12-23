import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { encolarEntregasCrm } from '../services/webhook-encolar';

const ahora = new Date('2026-12-14T08:00:00Z');
const evento = crearEventoLealtad({ tenantId: 't1', clienteId: 'c1', referenciaId: 'v1',
  tipo: 'COMPRA_COMPLETADA', datos: { totalCentavos: 500 }, ahora });
const fila = { ...evento, ocurridoEn: ahora, estado: 'RETENIDO' };
const destino = { destinoId: 'dest1', url: 'https://public.example.com/hook', aprobadoEn: new Date(0), aprobadoPor: 'op1' };
const db = { $queryRaw: vi.fn().mockResolvedValue([]), eventoLealtadOutbox: { findFirst: vi.fn() }, destinoWebhookCrm: { findMany: vi.fn() }, entregaWebhookCrm: { createMany: vi.fn() } };
const tx = db as unknown as Prisma.TransactionClient;
const input = { tenantId: 't1', eventoId: evento.id, ahora };
const encolar = (autorizado = true) => runWithTenantContext('t1', () => encolarEntregasCrm(tx, input, autorizado));
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValue([]);
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  db.eventoLealtadOutbox.findFirst.mockResolvedValue(fila);
  db.destinoWebhookCrm.findMany.mockResolvedValue([destino]);
  db.entregaWebhookCrm.createMany.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());
it.each([undefined, 'false', '1', 'TRUE'])('default off sin leer ni encolar %s', async flag => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', flag);
  expect(await encolar()).toBe(0);
  expect(db.eventoLealtadOutbox.findFirst).not.toHaveBeenCalled();
});
it('no encola sin entitlement ni tenant activo correcto', async () => {
  expect(await encolar(false)).toBe(0);
  await expect(runWithTenantContext('ajeno', () => encolarEntregasCrm(tx, input, true))).rejects.toThrow();
  expect(db.eventoLealtadOutbox.findFirst).not.toHaveBeenCalled();
});
it('encola nuevos eventos retenidos para destino aprobado desde antes del hecho, idempotente', async () => {
  expect(await encolar()).toBe(1);
  expect(db.destinoWebhookCrm.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenantId: 't1', activo: true, aprobadoPor: { not: null }, aprobadoEn: { lte: ahora }, eventos: { has: 'COMPRA_COMPLETADA' } },
  }));
  expect(db.entregaWebhookCrm.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [{
    tenantId: 't1', destinoId: 'dest1', eventoId: evento.id, id: expect.stringMatching(/^crm-delivery-v1-/), proximoIntento: ahora,
  }] });
  db.entregaWebhookCrm.createMany.mockResolvedValue({ count: 0 });
  expect(await encolar()).toBe(0);
});
it('no usa destino legacy/inseguro ni replay de hechos anteriores a aprobación', async () => {
  db.destinoWebhookCrm.findMany.mockResolvedValue([{ ...destino, url: 'https://127.0.0.1/x' },
    { ...destino, aprobadoEn: new Date(ahora.getTime() + 1) }, { ...destino, aprobadoPor: null }]);
  expect(await encolar()).toBe(0);
  expect(db.entregaWebhookCrm.createMany).not.toHaveBeenCalled();
});
it('no convierte evento simulado en entrega real', async () => {
  db.eventoLealtadOutbox.findFirst.mockResolvedValue({ ...fila, estado: 'SIMULADO' });
  expect(await encolar()).toBe(0);
  expect(db.destinoWebhookCrm.findMany).not.toHaveBeenCalled();
});
