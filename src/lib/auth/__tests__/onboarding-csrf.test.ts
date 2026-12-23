import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { validateCSRF } from '@/lib/auth/onboarding';

const REQUEST_ID = '550e8400-e29b-41d4-a716-446655440000';

/**
 * @description Crea una solicitud de onboarding para comprobar protección de origen.
 * @param {string} method - Método HTTP de la solicitud.
 * @param {Record<string, string>} headers - Encabezados HTTP de prueba.
 * @returns {NextRequest} Solicitud con origen local.
 */
function makeRequest(method: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://app.example.test/api/auth/onboarding/type', {
    method,
    headers,
  });
}

describe('validateCSRF', () => {
  it('rechaza mutaciones con cookie de onboarding sin encabezado Origin', () => {
    const request = makeRequest('POST', { cookie: 'onboarding_token=opaque' });

    expect(validateCSRF(REQUEST_ID, request)).toEqual({
      valid: false,
      error: 'Origen inválido para la solicitud de onboarding',
    });
  });

  it('rechaza mutaciones con cookie de onboarding desde otro origen', () => {
    const request = makeRequest('POST', {
      cookie: 'onboarding_token=opaque',
      origin: 'https://attacker.example',
    });

    expect(validateCSRF(REQUEST_ID, request).valid).toBe(false);
  });

  it('acepta mutaciones same-origin autenticadas con cookie', () => {
    const request = makeRequest('POST', {
      cookie: 'onboarding_token=opaque',
      origin: 'https://app.example.test',
    });

    expect(validateCSRF(REQUEST_ID, request)).toEqual({ valid: true });
  });

  it('acepta el origen público configurado detrás del proxy sin confiar en el puerto interno', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test');
    try {
      const request = new NextRequest('https://internal.example.test:8080/api/auth/onboarding/type', {
        method: 'POST',
        headers: { cookie: 'onboarding_token=opaque', origin: 'https://app.example.test' },
      });
      expect(validateCSRF(REQUEST_ID, request).valid).toBe(true);
      const forged = new NextRequest('https://internal.example.test:8080/api/auth/onboarding/type', {
        method: 'POST',
        headers: { cookie: 'onboarding_token=opaque', origin: 'https://internal.example.test:8080' },
      });
      expect(validateCSRF(REQUEST_ID, forged).valid).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('no requiere Origin para Bearer y no bloquea lecturas por cookie', () => {
    const bearerRequest = makeRequest('POST', { authorization: 'Bearer opaque' });
    const cookieRead = makeRequest('GET', { cookie: 'onboarding_token=opaque' });

    expect(validateCSRF(REQUEST_ID, bearerRequest)).toEqual({ valid: true });
    expect(validateCSRF(REQUEST_ID, cookieRead)).toEqual({ valid: true });
  });
});
