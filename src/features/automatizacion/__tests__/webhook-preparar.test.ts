import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { crearEventoLealtad } from '../services/evento-lealtad';
import { claveEntrega } from '../services/webhook-v1-seguridad';
import { prepararEntregaCrm } from '../services/webhook-preparar';
import { tieneLicenciaWebhook } from '../services/webhook-licencia';
vi.mock('../services/webhook-licencia', () => ({ tieneLicenciaWebhook: vi.fn() }));

const ahora = new Date('2026-12-14T08:00:00Z');
const evento = { ...crearEventoLealtad({ tenantId: 't1', clienteId: 'c1', referenciaId: 'v1',
  tipo: 'COMPRA_COMPLETADA', datos: { totalCentavos: 150 }, ahora }), ocurridoEn: ahora, estado: 'RETENIDO' };
const destino = { tenantId: 't1', destinoId: 'd1', url: 'https://receiver.example.com/hook',
  secretRef: 'fixture_ref', aprobadoPor: 'op', aprobadoEn: new Date(0), activo: true, eventos: ['COMPRA_COMPLETADA'], updatedAt: ahora };
const lease = { id: claveEntrega('t1', 'd1', evento.id), destinoId: 'd1', eventoId: evento.id, intentos: 1,
  leaseToken: 'token', leaseVence: new Date(ahora.getTime() + 30000) };
const fila = { ...lease, tenantId: 't1', evento, destino, estado: 'EN_PROCESO' };
const db = { entregaWebhookCrm: { findFirst: vi.fn() } };
const tx = db as unknown as Prisma.TransactionClient;
const preparar = () => runWithTenantContext('t1', () => prepararEntregaCrm(tx, 't1', lease, ahora));
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  vi.mocked(tieneLicenciaWebhook).mockResolvedValue(true); db.entregaWebhookCrm.findFirst.mockResolvedValue(fila); });
afterEach(() => vi.unstubAllEnvs());
it('revalida lease con margen, licencia y destino actual, prepara bytes mínimos sin secret real', async () => {
  const p = await preparar();
  expect(db.entregaWebhookCrm.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
    tenantId: 't1', id: lease.id, destinoId: 'd1', eventoId: evento.id, estado: 'EN_PROCESO',
    leaseToken: 'token', intentos: 1, leaseVence: { gt: new Date(ahora.getTime() + 11000) },
  } }));
  expect(p).toMatchObject({ estado: 'LISTO', url: destino.url, secretRef: 'fixture_ref', versionDestino: ahora.getTime(),
    clave: lease.id });
  if (p.estado !== 'LISTO') throw new Error('fixture');
  expect(JSON.parse(p.cuerpo.toString())).toMatchObject({ id: evento.id, datos: { totalCentavos: 150, moneda: 'CUP' } });
  expect(p.cuerpo.toString()).not.toMatch(/"tenantId"|"clienteId"|"referenciaId"/);
});
it.each([{ ...destino, activo: false }, { ...destino, tenantId: 'ajeno' },
  { ...destino, aprobadoEn: new Date(ahora.getTime() + 1) }, { ...destino, eventos: [] },
  { ...destino, url: 'https://localhost' }, { ...destino, secretRef: 'fake secret value' }])
('rechaza cambio/configuración no aprobada %j', async d => {
  db.entregaWebhookCrm.findFirst.mockResolvedValue({ ...fila, destino: d });
  expect(await preparar()).toEqual({ estado: 'CONFIGURACION' });
});
it('flag apagado o lease no vigente no toca licencia ni prepara transporte', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false');
  expect(await preparar()).toEqual({ estado: 'DETENIDO' });
  expect(db.entregaWebhookCrm.findFirst).not.toHaveBeenCalled();
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  db.entregaWebhookCrm.findFirst.mockResolvedValue(null);
  expect(await preparar()).toEqual({ estado: 'LEASE_NO_VIGENTE' });
  expect(tieneLicenciaWebhook).not.toHaveBeenCalled();
});
it('licencia revocada o evento ya simulado no permite transporte', async () => {
  vi.mocked(tieneLicenciaWebhook).mockResolvedValueOnce(false);
  expect(await preparar()).toEqual({ estado: 'CONFIGURACION' });
  db.entregaWebhookCrm.findFirst.mockResolvedValue({ ...fila, evento: { ...evento, estado: 'SIMULADO' } });
  expect(await preparar()).toEqual({ estado: 'CONFIGURACION' });
});
