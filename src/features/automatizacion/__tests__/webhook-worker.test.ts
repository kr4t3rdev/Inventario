import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { verificarWebhookV1 } from '../services/webhook-v1-seguridad';
import { procesarEntregaCrm } from '../services/webhook-worker';
import { tieneLicenciaWebhook } from '../services/webhook-licencia';
import { reclamarEntregaCrm } from '../services/webhook-lease';
import { prepararEntregaCrm } from '../services/webhook-preparar';
import { finalizarEntregaCrm } from '../services/webhook-finalizar';
vi.mock('../services/webhook-licencia', () => ({ tieneLicenciaWebhook: vi.fn() }));
vi.mock('../services/webhook-lease', () => ({ reclamarEntregaCrm: vi.fn() }));
vi.mock('../services/webhook-preparar', () => ({ prepararEntregaCrm: vi.fn(), MARGEN_ENVIO_MS: 11000 }));
vi.mock('../services/webhook-finalizar', () => ({ finalizarEntregaCrm: vi.fn() }));

const ahora = new Date('2026-12-14T08:00:00Z');
const clave = 'crm-delivery-v1-' + 'a'.repeat(64);
const lease = { id: clave, destinoId: 'd1', eventoId: 'e1', intentos: 1, leaseToken: 'token',
  leaseVence: new Date(ahora.getTime() + 30_000) };
const listo = { estado: 'LISTO' as const, url: 'https://receiver.example.com/hook', secretRef: 'ref1',
  versionDestino: 1, clave, cuerpo: Buffer.from('{"fixture":1}') };
const secreto = Buffer.from('sintetico_fixture_de_32_bytes_no_real');
const tx = { $queryRaw: vi.fn() };
const transaction = vi.fn((fn: (tx: unknown) => unknown) => fn(tx));
const db = { $transaction: transaction } as unknown as PrismaClient;
const resolverSecreto = vi.fn(), enviar = vi.fn();
const ejecutar = (autorizado = true) => procesarEntregaCrm(db, 't1', autorizado, { resolverSecreto, enviar });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  tx.$queryRaw.mockResolvedValue([{ ahora }]); transaction.mockImplementation(fn => fn(tx));
  vi.mocked(tieneLicenciaWebhook).mockResolvedValue(true);
  vi.mocked(reclamarEntregaCrm).mockResolvedValue(lease);
  vi.mocked(prepararEntregaCrm).mockResolvedValue(listo);
  vi.mocked(finalizarEntregaCrm).mockResolvedValue(true);
  resolverSecreto.mockResolvedValue(secreto); enviar.mockResolvedValue({ status: 204 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it('flag/entitlement detienen antes de leer secretos o enviar', async () => {
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false');
  expect(await ejecutar()).toBe('DETENIDO');
  expect(transaction).not.toHaveBeenCalled();
  vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'true');
  expect(await ejecutar(false)).toBe('DETENIDO');
  vi.mocked(tieneLicenciaWebhook).mockResolvedValue(false);
  expect(await ejecutar()).toBe('SIN_TRABAJO');
  expect(resolverSecreto).not.toHaveBeenCalled(); expect(enviar).not.toHaveBeenCalled();
});
it('secreto scoped, doble revalidación, firma exacta y CAS solo tras respuesta', async () => {
  expect(await ejecutar()).toBe('ENVIADO');
  expect(resolverSecreto).toHaveBeenCalledWith({ tenantId: 't1', destinoId: 'd1', secretRef: 'ref1' }, expect.anything());
  expect(prepararEntregaCrm).toHaveBeenCalledTimes(2);
  const [url, cuerpo, headers] = enviar.mock.calls[0];
  expect(url).toEqual(listo.url); expect(cuerpo).toEqual(listo.cuerpo);
  expect(headers['idempotency-key']).toBe(clave);
  expect(verificarWebhookV1(cuerpo, headers['x-crm-timestamp'], headers['x-crm-signature'], secreto, Math.floor(ahora.getTime()/1000))).toBe(true);
  expect(finalizarEntregaCrm).toHaveBeenCalledWith(tx, expect.objectContaining({ id: clave, tenantId: 't1', leaseToken: 'token', intento: 1, status: 204 }));
  expect(vi.mocked(finalizarEntregaCrm).mock.invocationCallOrder[0]).toBeGreaterThan(enviar.mock.invocationCallOrder[0]);
});
it('cambio de destino tras resolver secreto nunca envía', async () => {
  vi.mocked(prepararEntregaCrm).mockResolvedValueOnce(listo).mockResolvedValueOnce({ ...listo, versionDestino: 2 });
  expect(await ejecutar()).toBe('FALLO_TERMINAL');
  expect(enviar).not.toHaveBeenCalled();
  expect(finalizarEntregaCrm).toHaveBeenCalledWith(tx, expect.objectContaining({ configuracionInvalida: true }));
});
it('red transitoria se persiste para retry; si CAS expiró no promete éxito', async () => {
  enviar.mockRejectedValueOnce(new Error('fixture red'));
  expect(await ejecutar()).toBe('REINTENTO');
  vi.mocked(finalizarEntregaCrm).mockResolvedValue(false);
  expect(await ejecutar()).toBe('LEASE_NO_VIGENTE');
});
it('lease sin margen o secreto inválido no envía', async () => {
  vi.mocked(prepararEntregaCrm).mockResolvedValueOnce({ estado: 'LEASE_NO_VIGENTE' });
  expect(await ejecutar()).toBe('LEASE_NO_VIGENTE');
  expect(resolverSecreto).not.toHaveBeenCalled();
  resolverSecreto.mockResolvedValueOnce(null);
  expect(await ejecutar()).toBe('FALLO_TERMINAL');
  expect(enviar).not.toHaveBeenCalled();
});

it('proveedor de secreto lento vence a 5s, aborta y no inicia transporte', async () => {
  vi.useFakeTimers();
  resolverSecreto.mockImplementation(() => new Promise(() => {}));
  const p = ejecutar();
  const assertion = expect(p).resolves.toBe('REINTENTO');
  await vi.advanceTimersByTimeAsync(5000);
  await assertion;
  expect(resolverSecreto.mock.calls[0][1].aborted).toBe(true);
  expect(enviar).not.toHaveBeenCalled();
  expect(finalizarEntregaCrm).toHaveBeenCalledWith(tx, expect.objectContaining({ id: clave, intento: 1 }));
});

it('revocación del flag entre preparación y envío no abre transporte', async () => {
  resolverSecreto.mockImplementation(async () => {
    vi.stubEnv('CRM_LOYALTY_DELIVERY_ENABLED', 'false');
    vi.mocked(prepararEntregaCrm).mockResolvedValueOnce({ estado: 'DETENIDO' });
    return secreto;
  });
  expect(await ejecutar()).toBe('DETENIDO');
  expect(enviar).not.toHaveBeenCalled();
  expect(finalizarEntregaCrm).not.toHaveBeenCalled();
});
