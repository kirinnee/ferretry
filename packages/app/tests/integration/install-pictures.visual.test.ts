/** THROWAWAY (never merged): the install offer on Home and on the setup's last page, 390 wide, light and dark. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const home = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'INSTALL' });
const setup = visualScene({
  entry: new URL('../../../plugins/onboarding/tests/integration/app/fixtures/setup-flow-scene.tsx', import.meta.url).pathname,
  shots: 'INSTALL',
});
const DIR = process.env.FY_INSTALL_SHOTS_DIR ?? '';
const whole = async (page: Page, shot: string): Promise<void> => {
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  const size = page.viewportSize();
  if (size !== null) await page.setViewportSize({ width: size.width, height: Math.min(height + 40, 6000) });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(DIR, `${shot}.png`) });
};
const cells = [
  { width: 390, scheme: 'light' as const, look: 'paint' as const },
  { width: 390, scheme: 'dark' as const, look: 'paint' as const },
];
const look = (c: (typeof cells)[number]): string =>
  `style=paint&palette=watercolour&mode=${c.scheme}&theme=studio-${c.scheme}`;

describe('install pictures', () => {
  for (const c of cells)
    for (const kind of ['chrome', 'ios'] as const) {
      it(`home ${kind} ${c.scheme}`, () =>
        home.open(c, async (page, run) => {
          await run.goto(`/d/ws?install=${kind}&${look(c)}`);
          await page.waitForSelector('[data-install-dismiss]', { timeout: 60_000 });
          await settled(page);
          await whole(page, `home-${kind}-${c.scheme}`);
          if (kind === 'chrome' && c.scheme === 'light') {
            await page.locator('button[data-install-dismiss]').first().click();
            await page.waitForTimeout(600);
            await whole(page, 'home-after-not-now-light');
          }
        }));
      it(`setup ${kind} ${c.scheme}`, () =>
        setup.open(c, async (page, run) => {
          await run.goto(`/?case=end&install=${kind}&theme=studio-${c.scheme}`);
          await page.waitForSelector('[data-flow-end-offer="install"]', { timeout: 60_000 });
          await settled(page);
          await whole(page, `setup-${kind}-${c.scheme}`);
        }));
    }
});
