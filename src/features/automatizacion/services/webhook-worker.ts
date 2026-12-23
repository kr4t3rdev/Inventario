import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { tieneLicenciaWebhook } from './webhook-licencia';
import { reclamarEntregaCrm } from './webhook-lease';
import { prepararEntregaCrm, MARGEN_ENVIO_MS } from './webhook-preparar';
import { finalizarEntregaCrm } from './webhook-finalizar';
import { decidirEntrega, type IntentoWebhook } from './webhook-reintento';
import { firmarWebhookV1 } from './webhook-v1-seguridad';
import { enviarWebhookHttps, type RespuestaWebhook } from './webhook-transporte';

type ScopeSecreto = { tenantId: string; destinoId: string; secretRef: string };
export type DependenciasWorker = {
  resolverSecreto(scope: ScopeSecreto, signal: AbortSignal): Promise<Buffer | null>;
  enviar?(url: string, cuerpo: Buffer, cabeceras: Record<string, string>): Promise<RespuestaWebhook>;
};
const txOpts = { maxWait: 2000, timeout: 5000 };
const activo = () => process.env.CRM_LOYALTY_DELIVERY_ENABLED === 'true';

async function relojDb(tx: Prisma.TransactionClient): Promise<Date> {
  const [fila] = await tx.$queryRaw<Array<{ ahora: Date }>>`SELECT clock_timestamp() AS "ahora"`;
  if (!(fila?.ahora instanceof Date) || !Number.isFinite(fila.ahora.getTime())) throw new Error('Reloj de entrega inválido');
  return fila.ahora;
}
async function resolverConLimite(deps: DependenciasWorker, scope: ScopeSecreto): Promise<Buffer | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deps.resolverSecreto(scope, controller.signal),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Secreto no disponible')); }, 5000); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Un intento como máximo. No tiene scheduler ni proveedor de secretos real configurado. */
export async function procesarEntregaCrm(db: Pick<PrismaClient, '$transaction'>, tenantId: string,
  autorizado: boolean, deps: DependenciasWorker): Promise<string> {
  if (!autorizado || !activo()) return 'DETENIDO';
  if (!tenantId) throw new Error('Contexto de entrega inválido');
  return runWithTenantContext(tenantId, async () => {
    const lease = await db.$transaction(async tx => {
      const ahora = await relojDb(tx);
      if (!await tieneLicenciaWebhook(tx, tenantId, ahora)) return null;
      return reclamarEntregaCrm(tx, tenantId, ahora, autorizado);
    }, txOpts);
    if (!lease) return 'SIN_TRABAJO';

    const preparar = () => db.$transaction(async tx => {
      const ahora = await relojDb(tx);
      return { ahora, plan: await prepararEntregaCrm(tx, tenantId, lease, ahora) };
    }, txOpts);
    const finalizar = (resultado: Pick<IntentoWebhook, 'status' | 'retryAfter' | 'configuracionInvalida'>) =>
      db.$transaction(async tx => {
        const ahora = await relojDb(tx), jitter = Math.random();
        const input = { tenantId, id: lease.id, leaseToken: lease.leaseToken, intento: lease.intentos, ahora, jitter, ...resultado };
        const decision = decidirEntrega(input);
        return await finalizarEntregaCrm(tx, input) ? decision.estado : 'LEASE_NO_VIGENTE';
      }, txOpts);
    const primera = (await preparar()).plan;
    if (primera.estado !== 'LISTO') return primera.estado === 'CONFIGURACION' ? finalizar({ configuracionInvalida: true }) : primera.estado;
    if (!activo()) return 'DETENIDO';
    let secreto: Buffer | null;
    try { secreto = await resolverConLimite(deps, { tenantId, destinoId: lease.destinoId, secretRef: primera.secretRef }); }
    catch { return finalizar({}); }
    if (!Buffer.isBuffer(secreto) || secreto.length < 32) return finalizar({ configuracionInvalida: true });
    const privado = Buffer.from(secreto);
    try {
      const comienzo = performance.now();
      const { ahora, plan } = await preparar();
      if (plan.estado !== 'LISTO') return plan.estado === 'CONFIGURACION' ? finalizar({ configuracionInvalida: true }) : plan.estado;
      if (plan.versionDestino !== primera.versionDestino || plan.url !== primera.url ||
        plan.secretRef !== primera.secretRef || !plan.cuerpo.equals(primera.cuerpo)) return finalizar({ configuracionInvalida: true });
      if (!activo()) return 'DETENIDO';
      if (lease.leaseVence.getTime() - ahora.getTime() - (performance.now() - comienzo) < MARGEN_ENVIO_MS) return 'LEASE_NO_VIGENTE';
      const timestamp = Math.floor(ahora.getTime() / 1000);
      let respuesta: RespuestaWebhook;
      try {
        respuesta = await (deps.enviar ?? enviarWebhookHttps)(plan.url, plan.cuerpo, {
          'content-type': 'application/json', 'idempotency-key': plan.clave, 'x-crm-timestamp': String(timestamp),
          'x-crm-signature': firmarWebhookV1(plan.cuerpo, timestamp, privado),
        });
      } catch (error) {
        return finalizar({ configuracionInvalida: error instanceof Error &&
          ['Destino webhook inválido', 'Solicitud webhook inválida'].includes(error.message) });
      }
      return finalizar({ status: respuesta.status, retryAfter: respuesta.retryAfter });
    } finally { privado.fill(0); }
  });
}
