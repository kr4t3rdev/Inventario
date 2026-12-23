import jwt, { SignOptions } from 'jsonwebtoken';
import type { NextRequest } from 'next/server';

import { ONBOARDING_TOKEN_COOKIE } from '@/features/auth/services/onboarding-session';
import { getJwtSecret } from '@/lib/secrets';
import { getConfiguredPublicAppUrl } from '@/features/sales-agent/public-url';

export type OnboardingTokenPurpose =
  | 'email-verification'
  | 'onboarding'
  | 'resend-verification'
  | 'password-reset';

export interface OnboardingTokenPayload {
  userId: string;
  email: string;
  purpose: OnboardingTokenPurpose;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @description Valida el identificador de request y el origen de mutaciones autenticadas por cookie.
 * @param {string | null} requestId - Valor del header x-request-id.
 * @param {NextRequest} [request] - Solicitud para verificar origen en credenciales automáticas.
 * @returns {{ valid: false; error: string } | { valid: true }} Resultado de validación.
 */
export function validateCSRF(
  requestId: string | null,
  request?: NextRequest,
): { valid: false; error: string } | { valid: true } {
  if (!requestId) {
    return { valid: false, error: 'Header x-request-id requerido' };
  }
  if (!UUID_RE.test(requestId)) {
    return { valid: false, error: 'Header x-request-id debe ser un UUID' };
  }

  const isUnsafeMethod = request && !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const hasOnboardingCookie = request?.cookies.has(ONBOARDING_TOKEN_COOKIE);
  if (isUnsafeMethod && hasOnboardingCookie) {
    const origin = request.headers.get('origin');
    const requestOrigin = getConfiguredPublicAppUrl() ??
      (process.env.NODE_ENV !== 'production' && !process.env.NEXT_PUBLIC_APP_URL
        ? request.nextUrl.origin : null);
    if (!origin || !requestOrigin || origin !== requestOrigin) {
      return { valid: false, error: 'Origen inválido para la solicitud de onboarding' };
    }
  }

  return { valid: true };
}

/**
 * @description Genera un token temporal para verificación de email y onboarding.
 * @param {OnboardingTokenPayload} payload - Datos del usuario y propósito del token.
 * @param {string} expiresIn - Duración del token.
 * @returns {string} JWT firmado.
 */
export function signOnboardingToken(payload: OnboardingTokenPayload, expiresIn: string = '24h'): string {
  const options: SignOptions = { expiresIn: expiresIn as SignOptions['expiresIn'] };
  return jwt.sign(payload, getJwtSecret(), options);
}

/**
 * @description Verifica y decodifica un token temporal de onboarding.
 * @param {string} token - JWT a validar.
 * @param {OnboardingTokenPurpose[]} allowedPurposes - Propósitos aceptados para este token.
 * @returns {OnboardingTokenPayload} Payload validado.
 */
export function verifyOnboardingToken(
  token: string,
  allowedPurposes: OnboardingTokenPurpose[] = ['email-verification', 'onboarding'],
): OnboardingTokenPayload {
  const decoded = jwt.verify(token, getJwtSecret()) as OnboardingTokenPayload;
  if (!allowedPurposes.includes(decoded.purpose)) {
    throw new Error('Token de onboarding inválido');
  }
  return decoded;
}
