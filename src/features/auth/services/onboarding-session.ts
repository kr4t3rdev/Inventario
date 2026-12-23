import type { NextRequest } from 'next/server'

export const ONBOARDING_TOKEN_COOKIE = 'onboarding_token'
export const ONBOARDING_TOKEN_COOKIE_PATH = '/api/auth/onboarding'
export const ONBOARDING_TOKEN_MAX_AGE_SECONDS = 48 * 60 * 60

export function onboardingCookieOptions(token?: string) {
  return {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const,
    path: ONBOARDING_TOKEN_COOKIE_PATH, maxAge: token ? ONBOARDING_TOKEN_MAX_AGE_SECONDS : 0,
  }
}

const ONBOARDING_FLOW_STATUSES = new Set([
  'pending_email_verification',
  'selecting_user_type',
  'selecting_tenant',
  'awaiting_manager_approval',
  'awaiting_global_approval',
  'awaiting_sales_agent_approval',
])

/**
 * @description Determina si una cuenta permanece en un estado de onboarding válido.
 * @param {string | null} status - Estado actual persistido de onboarding.
 * @returns {boolean} Indica si el flujo de onboarding sigue abierto.
 */
export function isOnboardingFlowOpen(status: string | null): boolean {
  return status !== null && ONBOARDING_FLOW_STATUSES.has(status)
}

/**
 * @description Extrae un token de onboarding desde el Bearer legacy o la cookie HttpOnly.
 * @param {NextRequest} request - Solicitud entrante.
 * @returns {string | null} Token encontrado o null si no existe.
 */
export function getOnboardingToken(request: NextRequest): string | null {
  const cookieToken = request.cookies.get(ONBOARDING_TOKEN_COOKIE)?.value.trim()
  if (cookieToken) return cookieToken

  const authorization = request.headers.get('authorization') ?? ''
  if (authorization.startsWith('Bearer ')) {
    const bearerToken = authorization.slice('Bearer '.length).trim()
    if (bearerToken) return bearerToken
  }

  return null
}
