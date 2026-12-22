/**
 * SETTINGS › PROXIES in a real browser, at a phone (390) and a desktop (1280), light and dark, over fake data
 * (`fixtures/proxies-scene.tsx`): approved and unapproved workers with a 64-character name, without sideways scrolling.
 * Set `FY_PROXIES_SHOTS_DIR` to keep `<viewport>-<scheme>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const visual = visualScene({ entry: 'fixtures/proxies-scene.tsx', from: import.meta.dir, shots: 'PROXIES' });

const shotsDir = process.env.FY_PROXIES_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Proxies worker approval', () => {
  for (const viewport of cells(VIEWPORTS.flatMap(v => (['light', 'dark'] as const).map(scheme => ({ ...v, scheme })))))
    for (const scheme of (['light', 'dark'] as const).filter(item => item === viewport.scheme))
      it(`draws approval states without sideways scrolling (${viewport.name}, ${scheme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
        });
        try {
          const tab = await context.newPage();
          await tab.goto(`${visual.origin()}/?theme=studio-${scheme}`);
          await tab.waitForSelector('[data-proxy-workers]');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('Approved for home');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('Not approved for home');
          expect(await tab.locator('[data-proxy-workers]').innerText()).toContain('W'.repeat(64));
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          for (const row of await tab.locator('[data-proxy-workers] li').all()) {
            const bounds = await row.boundingBox();
            expect(bounds).not.toBeNull();
            if (viewport.phone) expect(bounds!.height).toBeGreaterThan(100);
            else {
              expect(bounds!.height).toBeLessThan(80);
              expect((await row.locator('strong').boundingBox())!.width).toBeGreaterThan(40);
            }
          }
          await tab.getByRole('button', { name: 'Approve sign-in', exact: true }).scrollIntoViewIfNeeded();
          await tab.evaluate(() => window.scrollTo(0, 0));
          if (shotsDir !== '') {
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}.png`), fullPage: true });
            await tab.screenshot({
              path: join(shotsDir, `${viewport.name}-${scheme}.jpg`),
              type: 'jpeg',
              quality: 30,
              fullPage: true,
            });
          }
        } finally {
          await context.close();
        }
      });
});
