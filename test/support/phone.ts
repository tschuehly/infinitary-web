import type { Page } from "playwright";

/**
 * Opens the phone's More panel (the screens, Talk, theme and fullscreen) if it is shut. A window
 * of 720px or more has no More: those controls are always in view, so this does nothing there.
 */
export async function more(page: Page) {
  const button = page.locator("#axr-more-open");
  if (!(await button.isVisible()) || (await page.locator("#axr-bar.more-open").count())) return;
  await button.click();
  await page.locator("#axr-bar.more-open").waitFor();
}
