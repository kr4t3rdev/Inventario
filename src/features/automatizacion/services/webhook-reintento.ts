export const MAX_INTENTOS_WEBHOOK = 6;
const RETRASOS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000] as const;
const MAX_RETRY_MS = RETRASOS_MS.at(-1)!;

export type IntentoWebhook = { intento: number; ahora: Date; jitter: number; status?: number; retryAfter?: string; configuracionInvalida?: boolean };
export type DecisionEntrega =
  | { estado: 'ENVIADO' }
  | { estado: 'REINTENTO'; proximoIntento: Date }
  | { estado: 'FALLO_TERMINAL'; motivo: 'HTTP_TERMINAL' | 'MAX_INTENTOS' | 'CONFIGURACION' };

function demoraRetryAfter(valor: string | undefined, ahora: number): number {
  if (!valor || valor.length > 128) return 0;
  let ms = 0;
  if (/^[0-9]+$/.test(valor)) ms = Number(valor) * 1000;
  else if (/^[A-Z][a-z]{2}, [0-9]{2} [A-Z][a-z]{2} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/.test(valor)) {
    ms = Date.parse(valor) - ahora;
  }
  return Number.isNaN(ms) ? 0 : Math.max(0, Math.min(ms, MAX_RETRY_MS));
}

/** No espera ni reintenta dentro del envío: persiste un siguiente intento acotado. */
export function decidirEntrega(input: IntentoWebhook): DecisionEntrega {
  const { intento, ahora, jitter, status, retryAfter, configuracionInvalida } = input;
  if (!Number.isInteger(intento) || intento < 1 || intento > MAX_INTENTOS_WEBHOOK ||
    !Number.isFinite(ahora.getTime()) || !Number.isFinite(jitter) || jitter < 0 || jitter > 1) throw new Error('Intento webhook inválido');
  if (configuracionInvalida) return { estado: 'FALLO_TERMINAL', motivo: 'CONFIGURACION' };
  if (status != null && (!Number.isInteger(status) || status < 100 || status > 599)) throw new Error('Respuesta webhook inválida');
  if (status != null && status >= 200 && status < 300) return { estado: 'ENVIADO' };
  if (status != null && status !== 408 && status !== 429 && status < 500) return { estado: 'FALLO_TERMINAL', motivo: 'HTTP_TERMINAL' };
  if (intento === MAX_INTENTOS_WEBHOOK) return { estado: 'FALLO_TERMINAL', motivo: 'MAX_INTENTOS' };
  const backoff = Math.round(RETRASOS_MS[intento - 1] * (0.9 + jitter * 0.2));
  const espera = Math.min(MAX_RETRY_MS, Math.max(backoff, demoraRetryAfter(retryAfter, ahora.getTime())));
  return { estado: 'REINTENTO', proximoIntento: new Date(ahora.getTime() + espera) };
}
