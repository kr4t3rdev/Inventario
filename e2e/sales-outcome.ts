import { expect, type Locator, type Page } from '@playwright/test'

/** Preserve the success assertion and add only the visible, bounded domain error on failure. */
export async function expectSalesOutcome(page: Page, success: Locator, timeout: number) {
  const errorToast = page.locator('[data-sonner-toast][data-type="error"]').first()
  const visibleError = errorToast.waitFor({ state: 'visible', timeout })
    .then(async () => (await errorToast.textContent())?.trim() ?? null)
    .catch(() => null)

  try {
    await expect(success).toBeVisible({ timeout })
  } catch (error) {
    const message = await visibleError
    // Do not print response bodies, stack traces, connection strings, or any
    // text resembling credentials/identifiers. Fixtures are local and synthetic.
    const safeMessage = message && message.length <= 180 &&
      /^[\p{L}\p{N} .,;:()¡!¿?→-]+$/u.test(message) &&
      !/secret|token|password|contrase[ñn]a|cookie|postgres|prisma|https?|sql|credential/i.test(message)
      ? message : '[sin mensaje de dominio seguro]'
    throw new Error(`Facturación E2E: ${safeMessage}`, { cause: error })
  }
}
