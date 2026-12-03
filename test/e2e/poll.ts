import type { Page } from 'playwright';

/**
 * Polls a JS expression in the page until it is truthy. `page.waitForFunction` with a string predicate
 * goes through `eval`, which the app's strict CSP (`script-src 'self'`) can reject: `evaluate` does not.
 */
export async function waitForExpr(page: Page, expression: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate<unknown>(expression)) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${expression}`);
}
