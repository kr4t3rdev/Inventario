import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ request: vi.fn(), lookup: vi.fn() }));
vi.mock('node:https', () => ({ request: mock.request, default: { request: mock.request } }));
vi.mock('node:dns/promises', () => ({ lookup: mock.lookup, default: { lookup: mock.lookup } }));
import { enviarWebhookHttps } from '../services/webhook-transporte';

const cuerpo = Buffer.from('{"fixture":1}');
const cabeceras = { 'content-type': 'application/json', 'idempotency-key': 'fixture' };
function fixture(statusCode = 200, headers = {}) {
  const res = Object.assign(new EventEmitter(), { statusCode, headers, destroy: vi.fn() });
  const req = Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
  mock.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  mock.request.mockImplementation((_options, cb) => {
    req.end.mockImplementation(() => cb(res));
    return req;
  });
  return { req, res };
}
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });
it('usa TLS hostname original y lookup fijado, sin proxy, keepalive ni redirects', async () => {
  const { req, res } = fixture(302, { location: 'https://localhost/private', 'retry-after': '30' });
  expect(await enviarWebhookHttps('https://receiver.example.com/hook', cuerpo, cabeceras)).toEqual({ status: 302, retryAfter: '30' });
  expect(mock.lookup).toHaveBeenCalledExactlyOnceWith('receiver.example.com', { all: true, verbatim: true });
  expect(mock.request).toHaveBeenCalledTimes(1);
  const [opts] = mock.request.mock.calls[0];
  expect(opts).toMatchObject({ hostname: 'receiver.example.com', servername: 'receiver.example.com', port: 443,
    path: '/hook', method: 'POST', family: 4, agent: false, rejectUnauthorized: true, autoSelectFamily: false });
  const cb = vi.fn();
  opts.lookup('receiver.example.com', { all: false }, cb);
  expect(cb).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  opts.lookup('otro.example.com', { all: false }, cb);
  expect(cb.mock.calls[1][0]).toBeInstanceOf(Error);
  expect(req.end).toHaveBeenCalledExactlyOnceWith(cuerpo);
  expect(res.destroy).toHaveBeenCalledTimes(1);
});
it('resolución privada no abre socket ni devuelve detalles sensibles', async () => {
  mock.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
  await expect(enviarWebhookHttps('https://receiver.example.com/hook', cuerpo, cabeceras)).rejects.toThrow('Destino webhook inválido');
  expect(mock.request).not.toHaveBeenCalled();
});
it('timeout total de 10s aborta socket sin esperar cuerpo', async () => {
  vi.useFakeTimers();
  const { req } = fixture();
  mock.request.mockImplementation(() => req);
  req.end.mockReset();
  const p = enviarWebhookHttps('https://receiver.example.com/hook', cuerpo, cabeceras);
  const assertion = expect(p).rejects.toThrow('Tiempo de entrega agotado');
  await vi.advanceTimersByTimeAsync(10_000);
  await assertion;
  expect(req.destroy).toHaveBeenCalled();
});
