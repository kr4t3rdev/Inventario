/**
 * @description Extrae un token Bearer de una solicitud HTTP.
 * @param {Request} request - Solicitud entrante.
 * @returns {string | null} Token Bearer no vacío o null.
 */
export function extractBearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return null;

  const token = authorization.replace('Bearer ', '').trim();
  return token || null;
}

/**
 * @description Extrae el token de sesión desde Bearer o la cookie auth_token.
 * @param {Request} request - Solicitud entrante.
 * @returns {string | null} Token de sesión no vacío o null.
 */
export function extractSessionToken(request: Request): string | null {
  const bearerToken = extractBearerToken(request);
  if (bearerToken) return bearerToken;

  const cookieHeader = request.headers.get('cookie') ?? '';
  for (const part of cookieHeader.split(';')) {
    const [name, ...valueParts] = part.trim().split('=');
    if (name === 'auth_token') {
      const value = valueParts.join('=').trim();
      return value || null;
    }
  }

  return null;
}
