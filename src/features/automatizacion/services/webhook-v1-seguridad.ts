import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const timestampValido = (t: number) => Number.isSafeInteger(t) && t >= 0;
const identificador = (s: string) => /^[A-Za-z0-9_-]{1,128}$/.test(s);

/** HMAC del timestamp de envío (segundos Unix), punto ASCII y bytes del cuerpo sin reserializar. */
export function firmarWebhookV1(cuerpo: Buffer, timestamp: number, secreto: Buffer): string {
  if (!timestampValido(timestamp) || !Buffer.isBuffer(cuerpo) || !Buffer.isBuffer(secreto) || secreto.length < 32) {
    throw new Error('Firma webhook inválida');
  }
  return 'sha256=' + createHmac('sha256', secreto).update(String(timestamp) + '.').update(cuerpo).digest('hex');
}

export function verificarWebhookV1(cuerpo: Buffer, timestamp: string, firma: string, secreto: Buffer, ahora: number): boolean {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/.test(firma) ||
    !timestampValido(ahora) || !timestampValido(Number(timestamp)) || Math.abs(ahora - Number(timestamp)) > 300 ||
    !Buffer.isBuffer(cuerpo) || !Buffer.isBuffer(secreto) || secreto.length < 32) return false;
  const esperado = firmarWebhookV1(cuerpo, Number(timestamp), secreto);
  return timingSafeEqual(Buffer.from(firma, 'ascii'), Buffer.from(esperado, 'ascii'));
}

/** Misma identidad en todo intento/replay explícito, separada del ID de evento. */
export function claveEntrega(tenantId: string, destinoId: string, eventoId: string): string {
  if (![tenantId, destinoId].every(identificador) || !/^crm-v1-[a-f0-9]{64}$/.test(eventoId)) {
    throw new Error('Identidad de entrega inválida');
  }
  return 'crm-delivery-v1-' + createHash('sha256').update(JSON.stringify([1, tenantId, destinoId, eventoId])).digest('hex');
}
