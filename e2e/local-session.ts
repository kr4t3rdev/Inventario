import { expect, type Page } from '@playwright/test';

/**
 * @description Autentica la página con las credenciales de la corrida local.
 * @param {Page} page - Página con contexto aislado de Playwright.
 * @returns {Promise<void>} Termina al recibir una sesión válida.
 */
export async function loginLocal({ page }: { page: Page }): Promise<void> {
  const email = process.env.E2E_USER_EMAIL;
  const password = process.env.E2E_USER_PASSWORD;
  if (!email?.startsWith('e2e-') || !email.endsWith('@test.invalid') || !password) {
    throw new Error('Faltan las credenciales locales del globalSetup.');
  }
  const response = await page.request.post('http://localhost:3001/api/auth/login', {
    data: { email, password },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(200);
  expect((await response.json()).user.email).toBe(email);
}
