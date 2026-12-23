import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { claveEntrega, firmarWebhookV1, verificarWebhookV1 } from '../services/webhook-v1-seguridad';

const secreto = Buffer.from('fixture-32-bytes-no-credencial-real');
const cuerpo = Buffer.from('{"x":"á","n":5}', 'utf8');
const timestamp = 1786700000;
const id = 'crm-v1-' + 'a'.repeat(64);
it('firma timestamp en segundos y bytes exactos, diferencia whitespace y encoding', () => {
  const esperado = 'sha256=' + createHmac('sha256', secreto).update(String(timestamp) + '.').update(cuerpo).digest('hex');
  expect(firmarWebhookV1(cuerpo, timestamp, secreto)).toBe(esperado);
  expect(verificarWebhookV1(cuerpo, String(timestamp), esperado, secreto, timestamp + 300)).toBe(true);
  expect(verificarWebhookV1(cuerpo, String(timestamp), esperado, secreto, timestamp - 300)).toBe(true);
  expect(verificarWebhookV1(Buffer.concat([cuerpo, Buffer.from(' ')]), String(timestamp), esperado, secreto, timestamp)).toBe(false);
  expect(verificarWebhookV1(cuerpo, String(timestamp + 1), esperado, secreto, timestamp)).toBe(false);
});
it('rechaza replays vencidos/futuros, firmas malformadas y claves débiles', () => {
  const firma = firmarWebhookV1(cuerpo, timestamp, secreto);
  for (const ahora of [timestamp + 301, timestamp - 301, NaN]) expect(verificarWebhookV1(cuerpo, String(timestamp), firma, secreto, ahora)).toBe(false);
  for (const f of ['sha256=' + '0'.repeat(64), firma.toUpperCase(), '', firma + 'x']) expect(verificarWebhookV1(cuerpo, String(timestamp), f, secreto, timestamp)).toBe(false);
  for (const t of ['1e9', '0' + timestamp, '-1', '1.5']) expect(verificarWebhookV1(cuerpo, t, firma, secreto, timestamp)).toBe(false);
  expect(() => firmarWebhookV1(cuerpo, timestamp, Buffer.alloc(16))).toThrow();
  expect(verificarWebhookV1(cuerpo, String(timestamp), firma, Buffer.alloc(16), timestamp)).toBe(false);
});
it('la clave de entrega es estable por tenant/destino/evento, opaca y sin colisiones de concatenación', () => {
  const k = claveEntrega('t1', 'dest1', id);
  expect(k).toMatch(/^crm-delivery-v1-[a-f0-9]{64}$/);
  expect(claveEntrega('t1', 'dest1', id)).toBe(k);
  expect(claveEntrega('t2', 'dest1', id)).not.toBe(k);
  expect(claveEntrega('t1', 'dest2', id)).not.toBe(k);
  expect(claveEntrega('t1', 'dest1', 'crm-v1-' + 'b'.repeat(64))).not.toBe(k);
  expect(() => claveEntrega('', 'dest1', id)).toThrow();
});
