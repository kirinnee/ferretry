/** Shared prep for the FINAL pictures: pick an option in the app's real SelectBox (a centred dialog on a phone, a popover on a laptop). */
import type { Page } from 'playwright-core';

/** Clicks the one SelectBox trigger inside `scope` and picks the option whose text is `name` (or the nth one). */
export const pick = async (page: Page, scope: string, name: string | number): Promise<void> => {
  const trigger = page.locator(`${scope} [data-select-box]`).first();
  await trigger.click();
  const options = page.locator('[role="option"]');
  await options.first().waitFor({ state: 'visible', timeout: 8_000 });
  const option =
    typeof name === 'string' ? options.filter({ hasText: name }).first() : options.nth(name);
  await option.click();
  await page
    .waitForFunction(() => document.querySelectorAll('[role="option"]').length === 0, null, {
      timeout: 8_000,
    })
    .catch(() => undefined);
  await page.waitForTimeout(300);
};
