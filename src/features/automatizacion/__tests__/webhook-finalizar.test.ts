import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { finalizarEntregaCrm } from '../services/webhook-finalizar';

const ahora = new Date('2026-12-14T08:00:00Z');
const input = { tenantId: 't1', id: 'crm-delivery-v1-' + 'a'.repeat(64), leaseToken: 'lease-1',
  intento: 1, ahora, jitter: 0.5 };
const db = { entregaWebhookCrm: { updateMany: vi.fn() } };
const tx = db as unknown as Prisma.TransactionClient;
const finalizar = (extra = {}) => runWithTenantContext('t1', () => finalizarEntregaCrm(tx, { ...input, ...extra }));
beforeEach(() => { vi.resetAllMocks(); db.entregaWebhookCrm.updateMany.mockResolvedValue({ count: 1 }); });
it('confirma solo respuesta 2xx al lease vigente exacto y libera lease', async () => {
  expect(await finalizar({ status: 204 })).toBe(true);
  expect(db.entregaWebhookCrm.updateMany).toHaveBeenCalledWith({
    where: { tenantId: 't1', id: input.id, estado: 'EN_PROCESO', leaseToken: 'lease-1', leaseVence: { gt: ahora }, intentos: 1 },
    data: { estado: 'ENVIADO', enviadoEn: ahora, terminalEn: null, motivo: null, proximoIntento: null,
      leaseToken: null, leaseVence: null, ultimoStatus: 204 },
  });
});
it('reintento persiste fecha acotada y no guarda cuerpo/error ni marca éxito', async () => {
  expect(await finalizar({ status: 429, retryAfter: '120' })).toBe(true);
  expect(db.entregaWebhookCrm.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: {
    estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 120000), enviadoEn: null,
    terminalEn: null, motivo: null, leaseToken: null, leaseVence: null, ultimoStatus: 429,
  } }));
});
it('6º error de red terminal y revocación de destino no se considera enviado', async () => {
  await finalizar({ intento: 6 });
  expect(db.entregaWebhookCrm.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
    estado: 'FALLO_TERMINAL', motivo: 'MAX_INTENTOS', terminalEn: ahora, ultimoStatus: null,
  }) }));
  await finalizar({ configuracionInvalida: true });
  expect(db.entregaWebhookCrm.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({
    estado: 'FALLO_TERMINAL', motivo: 'CONFIGURACION', enviadoEn: null,
  }) }));
});
it('un lease sustituido o vencido no modifica nada y contexto ajeno rechaza', async () => {
  db.entregaWebhookCrm.updateMany.mockResolvedValueOnce({ count: 0 });
  expect(await finalizar({ status: 200 })).toBe(false);
  await expect(runWithTenantContext('otro', () => finalizarEntregaCrm(tx, { ...input, status: 200 }))).rejects.toThrow();
  expect(db.entregaWebhookCrm.updateMany).toHaveBeenCalledTimes(1);
});
