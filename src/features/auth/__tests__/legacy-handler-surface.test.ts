import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const handlersPath = resolve(process.cwd(), 'src/features/auth/api/handlers.ts');

/**
 * @description Verifica que el módulo de registro/onboarding no conserve handlers
 * de autenticación JWT legacy que ya no están montados por ninguna ruta.
 * @returns {void} Completa al validar la superficie pública del módulo.
 */
describe('legacy auth handler surface', () => {
  it('does not export superseded JWT login, logout, me or refresh handlers', () => {
    const source = readFileSync(handlersPath, 'utf8');

    expect(source).not.toMatch(
      /export async function (login|logout|me|refreshToken)\s*\(/,
    );
    expect(source).not.toContain('from "jsonwebtoken"');
    expect(source).not.toContain('prisma.userSession');
  });

  it('keeps registration and onboarding handlers available', () => {
    const source = readFileSync(handlersPath, 'utf8');

    for (const handlerName of [
      'register',
      'verifyEmail',
      'onboardingMe',
      'resendVerification',
      'onboardingTenant',
      'onboardingType',
    ]) {
      expect(source).toContain(`export async function ${handlerName}(`);
    }
  });
});
