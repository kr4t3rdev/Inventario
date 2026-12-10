import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

const REFRESH_TOKEN_BYTES = 32;
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

interface MobileToken {
  token: string;
  expiresInSeconds: number;
}

export interface MobileTokenPair {
  accessToken: MobileToken;
  refreshToken: MobileToken;
}

interface SessionStore {
  session: Pick<PrismaClient['session'], 'findUnique' | 'updateMany'>;
}

/**
 * @description Crea el adaptador móvil usando la sesión Better Auth como autoridad.
 * @param {SessionStore} prisma - Almacén Prisma de sesiones Better Auth.
 * @returns {object} Operaciones para emitir y rotar tokens móviles.
 */
export function createMobileSessionBridge(prisma: SessionStore) {
  /**
   * @description Genera un refresh token criptográfico y devuelve la sesión actual como access token.
   * @param {string} sessionToken - Token de una sesión Better Auth vigente.
   * @returns {Promise<MobileTokenPair>} Par de tokens compatible con clientes móviles.
   */
  async function issue(sessionToken: string): Promise<MobileTokenPair> {
    const session = await prisma.session.findUnique({ where: { token: sessionToken } });
    const now = new Date();
    if (!session || session.expiresAt <= now) {
      throw new Error('La sesión de autenticación no es válida');
    }

    const refreshToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const update = await prisma.session.updateMany({
      where: { id: session.id, expiresAt: { gt: now } },
      data: { mobileRefreshTokenHash: hashToken(refreshToken) },
    });
    if (update.count !== 1) throw new Error('La sesión de autenticación no es válida');

    const expiresInSeconds = Math.max(0, Math.floor((session.expiresAt.getTime() - now.getTime()) / 1000));
    return {
      accessToken: { token: sessionToken, expiresInSeconds },
      refreshToken: { token: refreshToken, expiresInSeconds },
    };
  }

  /**
   * @description Rota atómicamente la sesión y el refresh token para impedir su replay.
   * @param {string} refreshToken - Refresh token vigente recibido por el cliente.
   * @returns {Promise<MobileTokenPair>} Nuevo par de tokens móviles.
   */
  async function refresh(refreshToken: string): Promise<MobileTokenPair> {
    const now = new Date();
    const nextAccessToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const nextRefreshToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000);
    const update = await prisma.session.updateMany({
      where: {
        mobileRefreshTokenHash: hashToken(refreshToken),
        expiresAt: { gt: now },
      },
      data: {
        token: nextAccessToken,
        mobileRefreshTokenHash: hashToken(nextRefreshToken),
        expiresAt,
        updatedAt: now,
      },
    });
    if (update.count !== 1) throw new Error('El token de actualización no es válido');

    return {
      accessToken: { token: nextAccessToken, expiresInSeconds: SESSION_TTL_SECONDS },
      refreshToken: { token: nextRefreshToken, expiresInSeconds: SESSION_TTL_SECONDS },
    };
  }

  return { issue, refresh };
}

/**
 * @description Calcula el hash irreversible usado para localizar un refresh token.
 * @param {string} token - Token de entrada que no debe persistirse en claro.
 * @returns {string} Hash SHA-256 codificado como hexadecimal.
 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
