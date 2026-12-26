import { createHash } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions';

type DB = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/**
 * @description Identifica una solicitud JSON sin depender del orden de sus propiedades.
 * @param {unknown} input - Cuerpo JSON recibido, sin credenciales.
 * @returns {string} Huella del contenido; conserva el orden de los ítems.
 */
function fingerprint(input: unknown): string {
  const json = JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash('sha256').update(json).digest('hex');
}

/**
 * @description Recibo persistente de una venta móvil, aislado por empresa y operador.
 * @param {string} tenantId - Empresa autenticada.
 * @param {string} userId - Operador autenticado.
 * @param {string} key - UUID de la operación.
 * @param {unknown} input - Solicitud original.
 * @returns {object} Operaciones de consulta, exclusión y confirmación.
 */
export function ventaMovilRecibo(tenantId: string, userId: string, key: string, input: unknown) {
  const hash = fingerprint(input);
  const scope = JSON.stringify([tenantId, userId, key.toLowerCase()]);

  /**
   * @description Recupera la operación previa o rechaza la reutilización de la clave.
   * @param {DB} db - Cliente de lectura o transacción.
   * @returns {Promise<string | undefined>} Identificador de la venta ya confirmada.
   */
  async function find(db: DB): Promise<string | undefined> {
    const [row] = await db.$queryRaw<Array<{ ventaId: string; huella: string }>>`
      SELECT "ventaId", "huella" FROM "VentaMovilRecibo"
      WHERE "tenantId" = ${tenantId} AND "userId" = ${userId} AND "clave" = ${key}::uuid`;
    if (row && row.huella !== hash) {
      throw new ActionError('La clave ya se usó para otra venta.', 'IDEMPOTENCY_CONFLICT');
    }
    return row?.ventaId;
  }

  return {
    find,
    /** Serializa solo esta operación hasta el commit o rollback de la venta. */
    async lock(tx: DB) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      return find(tx);
    },
    /** El recibo y todos los efectos de la venta se confirman juntos. */
    async save(tx: DB, ventaId: string) {
      await tx.$executeRaw`
        INSERT INTO "VentaMovilRecibo" ("tenantId", "userId", "clave", "huella", "ventaId")
        VALUES (${tenantId}, ${userId}, ${key}::uuid, ${hash}, ${ventaId})`;
    },
  };
}
