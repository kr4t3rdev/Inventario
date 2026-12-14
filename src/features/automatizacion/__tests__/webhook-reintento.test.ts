import { expect, it } from 'vitest';
import { decidirEntrega } from '../services/webhook-reintento';

const ahora = new Date('2026-12-14T08:00:00Z');
const entrada = { intento: 1, ahora, jitter: 0.5 };
it.each([200, 201, 204, 299])('solo 2xx confirma entrega (%s)', status => {
  expect(decidirEntrega({ ...entrada, status })).toEqual({ estado: 'ENVIADO' });
});
it.each([300, 301, 302, 400, 401, 403, 404, 409, 422])('redirección u otro 4xx terminal (%s)', status => {
  expect(decidirEntrega({ ...entrada, status })).toEqual({ estado: 'FALLO_TERMINAL', motivo: 'HTTP_TERMINAL' });
});
it.each([408, 429, 500, 503, 599, undefined])('retry para transitorio o red (%s)', status => {
  expect(decidirEntrega({ ...entrada, status })).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 60_000) });
  expect(decidirEntrega({ ...entrada, status, intento: 6 })).toEqual({ estado: 'FALLO_TERMINAL', motivo: 'MAX_INTENTOS' });
});
it('acota backoff de 5 reintentos y jitter, nunca séptimo intento', () => {
  const retrasos = [60, 300, 1800, 7200, 43200];
  for (const [i, segundos] of retrasos.entries()) expect(decidirEntrega({ ...entrada, status: 503, intento: i + 1 }))
    .toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + segundos * 1000) });
  expect(decidirEntrega({ ...entrada, jitter: 0, status: 503 })).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 54_000) });
  expect(decidirEntrega({ ...entrada, jitter: 1, status: 503 })).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 66_000) });
  expect(() => decidirEntrega({ ...entrada, intento: 7, status: 200 })).toThrow();
});
it('respeta Retry-After válido y limitado a 12 horas, sin acortar el backoff', () => {
  const resultado = (retryAfter: string) => decidirEntrega({ ...entrada, status: 429, retryAfter });
  expect(resultado('120')).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 120_000) });
  expect(resultado('Mon, 14 Dec 2026 08:03:00 GMT')).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 180_000) });
  expect(resultado('999999')).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 43_200_000) });
  for (const r of ['0','-1','garbage','1.5']) expect(resultado(r)).toEqual({ estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + 60_000) });
});
it('destino no aprobado o configuración inválida falla cerrado', () => {
  expect(decidirEntrega({ ...entrada, configuracionInvalida: true })).toEqual({ estado: 'FALLO_TERMINAL', motivo: 'CONFIGURACION' });
});
