/**
 * A page whose clock was installed (`context.clock.install()`: time still runs by itself) can be JUMPED over a wait that is the
 * page's own timer, such as the one-second poll of a download on the machine. These steps move that clock one second at a time
 * until the thing shows, so the test waits for the CONDITION and the page's timers cost no real time.
 */
import type { Locator, Page } from 'playwright-core';

/** Advances the page's clock a second at a time until `target` is visible; fails (naming it) when it never shows. */
export async function untilVisible(tab: Page, target: Locator, steps = 30): Promise<void> {
  for (let step = 0; step < steps; step += 1) {
    if (await target.isVisible()) return;
    await tab.clock.runFor(1_000);
  }
  await target.waitFor({ state: 'visible', timeout: 2_000 });
}
