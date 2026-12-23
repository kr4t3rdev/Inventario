import { lookup } from 'node:dns/promises';
import { request, type RequestOptions } from 'node:https';
import type { ClientRequest } from 'node:http';
import { fijarDestinoWebhook } from './webhook-destino';

export type RespuestaWebhook = { status: number; retryAfter?: string };
const cabecerasPermitidas = new Set(['content-type', 'idempotency-key', 'x-crm-timestamp', 'x-crm-signature']);

/** Transporte D4. Socket directo a IP fijada, TLS valida hostname original, no redirects ni cuerpo de respuesta. */
export async function enviarWebhookHttps(url: string, cuerpo: Buffer, cabeceras: Record<string, string>): Promise<RespuestaWebhook> {
  if (!Buffer.isBuffer(cuerpo) || cuerpo.length > 16_384 || Object.keys(cabeceras).some(k => !cabecerasPermitidas.has(k))) {
    throw new Error('Solicitud webhook inválida');
  }
  return new Promise((resolve, reject) => {
    let req: ClientRequest | undefined, terminado = false;
    const finalizar = (error: Error | null, respuesta?: RespuestaWebhook) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(respuesta!);
    };
    const timer = setTimeout(() => {
      finalizar(new Error('Tiempo de entrega agotado'));
      req?.destroy();
    }, 10_000);
    void fijarDestinoWebhook(url, host => lookup(host, { all: true, verbatim: true })).then(destino => {
      if (terminado) return;
      const opcionesHttps: RequestOptions & { autoSelectFamily: false } = {
        hostname: destino.hostname, servername: destino.hostname, port: 443, path: destino.pathname,
        method: 'POST', family: destino.family, agent: false, rejectUnauthorized: true, autoSelectFamily: false,
        lookup: (host, opciones, cb) => {
          if (host !== destino.hostname) return cb(new Error('Destino webhook inválido'), '', 0);
          if (opciones.all) return cb(null, [{ address: destino.address, family: destino.family }]);
          return cb(null, destino.address, destino.family);
        },
        headers: { ...cabeceras, 'content-length': cuerpo.length },
      };
      req = request(opcionesHttps, res => {
        const retry = res.headers['retry-after'];
        const status = res.statusCode;
        res.destroy();
        if (!status) return finalizar(new Error('Respuesta webhook inválida'));
        finalizar(null, { status, ...(typeof retry === 'string' && retry.length <= 128 ? { retryAfter: retry } : {}) });
      });
      req.on('error', () => finalizar(new Error('Error de transporte webhook')));
      req.end(cuerpo);
    }).catch(error => finalizar(new Error(error instanceof Error && error.message === 'Destino webhook inválido'
      ? error.message : 'No se pudo resolver o conectar destino')));
  });
}
