import { timingSafeEqual } from 'node:crypto';

export const GOOGLE_OAUTH_STATE_COOKIE = 'google_oauth_state';
export const GOOGLE_OAUTH_CODE_VERIFIER_COOKIE = 'google_oauth_code_verifier';
export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/auth/google/callback';
export const GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS = 600;

/**
 * @description Compara el state de Google con el valor ligado a la solicitud del navegador.
 * @param {string | undefined} expectedState - State aleatorio almacenado en cookie.
 * @param {string | null} receivedState - State recibido en el callback OAuth.
 * @returns {boolean} Indica si ambos valores existen y coinciden en tiempo constante.
 */
export function matchesGoogleOAuthState(
  expectedState: string | undefined,
  receivedState: string | null,
): boolean {
  if (!expectedState || !receivedState) return false;

  const expected = Buffer.from(expectedState, 'utf8');
  const received = Buffer.from(receivedState, 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}
