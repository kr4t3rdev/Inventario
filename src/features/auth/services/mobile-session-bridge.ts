import { createHash, randomBytes } from 'node:crypto';
import { ACCESS_TTL_SECONDS, activeSessionAccess, REFRESH_TTL_SECONDS } from '@/lib/auth/session-scope';

const REFRESH_TOKEN_BYTES = 32;

/**
 * @description Limita el acceso al menor plazo entre 15 minutos y la sesión.
 * @param {Date} start - Instante de emisión.
 * @param {Date} end - Límite de renovación.
 * @returns {Date} Caducidad persistida del acceso.
 */
function accessExpiry(start: Date, end: Date): Date {
  return new Date(Math.min(start.getTime() + ACCESS_TTL_SECONDS * 1000, end.getTime()));
}

interface SessionRecord {
  id: string;
  token: string;
  expiresAt: Date;
  refreshExpiresAt: Date | null;
}

interface SessionStore {
  findUnique(args: { where: { token: string } }): Promise<SessionRecord | null>;
  updateMany(args: {
    where: {
      id?: string;
      token?: string;
      mobileRefreshTokenHash?: string | null;
      refreshExpiresAt?: { gt: Date };
      accessExpiresAt?: { gt: Date };
      expiresAt: { gt: Date };
    };
    data: {
      token?: string;
      mobileRefreshTokenHash: string;
      activeTenantId?: string | null;
      expiresAt?: Date;
      refreshExpiresAt?: Date;
      updatedAt: Date;
      accessExpiresAt: Date;
    };
  }): Promise<{ count: number }>;
}

interface MobileSessionBridgeOptions {
  now?: () => Date;
  createToken?: () => string;
}

interface MobileToken {
  token: string;
  expiresInSeconds: number;
}

export interface MobileTokenPair {
  accessToken: MobileToken;
  refreshToken: MobileToken;
}

/**
 * @description Vincula refresh tokens móviles con sesiones Better Auth persistidas.
 * @param {SessionStore} store - Adaptador mínimo de persistencia de sesiones.
 * @param {MobileSessionBridgeOptions} options - Reloj y generador opcionales para pruebas.
 * @returns {{ issue: (token: string) => Promise<MobileTokenPair>; refresh: (token: string) => Promise<MobileTokenPair> }} Operaciones del puente móvil.
 */
export function createMobileSessionBridge(
  store: SessionStore,
  options: MobileSessionBridgeOptions = {},
) {
  const now = options.now ?? (() => new Date());
  const createToken = options.createToken ?? (() => randomBytes(REFRESH_TOKEN_BYTES).toString('base64url'));

  /**
   * @description Asocia un refresh aleatorio con una sesión Better Auth existente.
   * @param {string} sessionToken - Token Better Auth recién emitido.
   * @returns {Promise<MobileTokenPair>} Par de tokens compatible con Mobile v1.
   */
  async function issue(
    sessionToken: string,
    activeTenantId?: string | null,
  ): Promise<MobileTokenPair> {
    const issuedAt = now();
    const session = await store.findUnique({ where: { token: sessionToken } });
    if (!session || session.expiresAt <= issuedAt) {
      throw new Error('La sesión de autenticación no es válida');
    }

    const refreshExpiresAt = new Date(Math.min(
      session.expiresAt.getTime(), issuedAt.getTime() + REFRESH_TTL_SECONDS * 1000,
    ));
    const refreshToken = createToken();
    const updated = await store.updateMany({
      where: {
        id: session.id, token: sessionToken, expiresAt: { gt: issuedAt },
        mobileRefreshTokenHash: null,
      },
      data: {
        accessExpiresAt: accessExpiry(issuedAt, refreshExpiresAt),
        refreshExpiresAt,
        mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken),
        updatedAt: issuedAt,
        ...(activeTenantId !== undefined && { activeTenantId }),
      },
    });
    if (updated.count !== 1) {
      throw new Error('La sesión de autenticación no es válida');
    }

    const expiresInSeconds = Math.floor((refreshExpiresAt.getTime() - issuedAt.getTime()) / 1000);
    return {
      accessToken: {
        token: sessionToken, expiresInSeconds: Math.min(ACCESS_TTL_SECONDS, expiresInSeconds),
      },
      refreshToken: { token: refreshToken, expiresInSeconds },
    };
  }

  /**
   * @description Rota atómicamente acceso y refresh para rechazar replay concurrente.
   * @param {string} refreshToken - Refresh token presentado por el cliente móvil.
   * @returns {Promise<MobileTokenPair>} Nuevo par de tokens.
   */
  async function refresh(
    refreshToken: string,
    activeTenantId?: string | null,
  ): Promise<MobileTokenPair> {
    const refreshedAt = now();
    const accessToken = createToken();
    const nextRefreshToken = createToken();
    const refreshExpiresAt = new Date(refreshedAt.getTime() + REFRESH_TTL_SECONDS * 1000);
    const updated = await store.updateMany({
      where: {
        mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken),
        expiresAt: { gt: refreshedAt },
        refreshExpiresAt: { gt: refreshedAt },
      },
      data: {
        token: accessToken,
        accessExpiresAt: accessExpiry(refreshedAt, refreshExpiresAt),
        mobileRefreshTokenHash: hashMobileRefreshToken(nextRefreshToken),
        refreshExpiresAt,
        expiresAt: refreshExpiresAt,
        updatedAt: refreshedAt,
        ...(activeTenantId !== undefined && { activeTenantId }),
      },
    });
    if (updated.count !== 1) {
      throw new Error('El token de actualización no es válido');
    }

    return {
      accessToken: { token: accessToken, expiresInSeconds: ACCESS_TTL_SECONDS },
      refreshToken: { token: nextRefreshToken, expiresInSeconds: REFRESH_TTL_SECONDS },
    };
  }

  /**
   * @description Rota acceso y refresh al cambiar el tenant activo de una sesión.
   * @param {string} sessionToken - Token de acceso actual.
   * @param {string} activeTenantId - Tenant validado para la sesión.
   * @returns {Promise<MobileTokenPair>} Par nuevo; el token anterior queda revocado.
   */
  async function rotateAccess(
    sessionToken: string,
    activeTenantId: string,
  ): Promise<MobileTokenPair> {
    const rotatedAt = now();
    const session = await store.findUnique({ where: { token: sessionToken } });
    if (!session?.refreshExpiresAt || session.refreshExpiresAt <= rotatedAt || session.expiresAt <= rotatedAt) {
      throw new Error('La sesión de autenticación no es válida');
    }

    const deadline = new Date(Math.min(session.refreshExpiresAt.getTime(), session.expiresAt.getTime()));
    const accessToken = createToken();
    const refreshToken = createToken();
    const updated = await store.updateMany({
      where: {
        id: session.id, ...activeSessionAccess(sessionToken, rotatedAt),
      },
      data: {
        accessExpiresAt: accessExpiry(rotatedAt, deadline),
        token: accessToken,
        mobileRefreshTokenHash: hashMobileRefreshToken(refreshToken),
        activeTenantId,
        updatedAt: rotatedAt,
      },
    });
    if (updated.count !== 1) {
      throw new Error('La sesión de autenticación no es válida');
    }

    const expiresInSeconds = Math.floor((deadline.getTime() - rotatedAt.getTime()) / 1000);
    return {
      accessToken: {
        token: accessToken, expiresInSeconds: Math.min(ACCESS_TTL_SECONDS, expiresInSeconds),
      },
      refreshToken: { token: refreshToken, expiresInSeconds },
    };
  }

  return { issue, refresh, rotateAccess };
}

/**
 * @description Calcula el hash SHA-256 de un token para persistir solo su derivado.
 * @param {string} token - Token aleatorio en claro.
 * @returns {string} Hash hexadecimal irreversible.
 */
export function hashMobileRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
