import { createHash, randomBytes } from 'node:crypto'
import { CodeChallengeMethod } from 'google-auth-library'
import { NextRequest, NextResponse } from 'next/server'
import { google } from 'googleapis'
import {
  GOOGLE_OAUTH_CALLBACK_PATH,
  GOOGLE_OAUTH_CODE_VERIFIER_COOKIE,
  GOOGLE_OAUTH_STATE_COOKIE,
  GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS,
} from '@/features/auth/services/google-oauth-state'

export const dynamic = 'force-dynamic'

/**
 * @description Genera la URL de autorización de Google y redirige al usuario
 * @param {NextRequest} request - Request de Next.js
 * @returns {NextResponse} Redirección a Google OAuth
 */
export async function GET(request: NextRequest) {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET
    const redirectUri = process.env.GOOGLE_REDIRECT_URI
    if (!clientId || !clientSecret || !redirectUri) {
      return NextResponse.json({ error: 'Google OAuth no está configurado' }, { status: 503 })
    }

    const state = randomBytes(32).toString('base64url')
    const codeVerifier = randomBytes(32).toString('base64url')
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri)

    const scopes = [
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
    ]

    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: scopes,
      prompt: 'consent',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    })

    const response = NextResponse.redirect(authUrl)
    const cookieOptions = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: GOOGLE_OAUTH_CALLBACK_PATH,
      maxAge: GOOGLE_OAUTH_STATE_MAX_AGE_SECONDS,
    }
    response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, state, cookieOptions)
    response.cookies.set(GOOGLE_OAUTH_CODE_VERIFIER_COOKIE, codeVerifier, cookieOptions)
    return response
  } catch (error) {
    console.error('Error en Google authorize:', error)
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 })
  }
}
